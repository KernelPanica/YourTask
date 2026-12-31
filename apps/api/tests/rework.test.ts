import { grantScenarioRights } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppNotification, BoardView, Me, SearchResult, Ticket, TicketSummary } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let qa: Client;
let coder: Client;

beforeEach(async () => {
  app = await createTestApp();
  [admin, qa, coder] = (await Promise.all(
    ["admin", "anna", "ben"].map(async (login) => (await signIn(app, { login })).user),
  )) as [Client, Client, Client];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

const url = (key: string) => `/api/v1/tickets/${key}`;
async function get<T>(user: Client, path: string): Promise<T> {
  const result = await user.request("GET", path);
  expect(result.statusCode, result.body).toBe(200);
  return result.json() as T;
}
async function send<T>(user: Client, method: string, path: string, body: unknown, status: number): Promise<T> {
  const result = await user.request(method, path, body, await csrf(user));
  expect(result.statusCode, result.body).toBe(status);
  return result.json() as T;
}
const ticket = (key: string, who = admin) => get<Ticket>(who, url(key));
const search = (query: string, who = admin) =>
  get<SearchResult<TicketSummary>>(who, `/api/v1/search?q=${encodeURIComponent(query)}`);
const notes = (who: Client) => get<{ items: AppNotification[] }>(who, "/api/v1/notifications");

async function createStory(inTest: boolean) {
  await grantScenarioRights(admin, qa, "space-production", { create: ["all"] });
  const [owner, tester, assignee] = await Promise.all(
    [admin, qa, coder].map(async (who) => (await get<Me>(who, "/api/v1/me")).user.id),
  );
  const team = await send<{ id: string }>(
    admin,
    "POST",
    "/api/v1/feature-teams",
    {
      name: "Жабы",
      key: "Frogs",
      memberIds: [tester, assignee],
    },
    201,
  );
  const stream = await send<{ id: string }>(
    admin,
    "POST",
    "/api/v1/guilds",
    {
      name: "ГД",
      key: "GD",
      leadId: owner,
    },
    201,
  );
  const created = await send<Ticket>(
    admin,
    "POST",
    "/api/v1/tickets",
    {
      title: "Переключение персонажа в бою",
      typeId: "type-story",
      spaceId: "space-production",
    },
    201,
  );
  await send<Ticket>(
    admin,
    "PATCH",
    url(created.key),
    {
      version: created.version,
      people: { assigneeIds: [assignee], testerId: tester, customerId: owner },
      values: {
        team: team.id,
        stream: [stream.id],
        due_date: "2030-12-18",
        test_required: inTest ? "field-test-required-yes" : "field-test-required-no",
      },
    },
    200,
  );
  const fresh = await ticket(created.key);
  const story = await send<Ticket>(
    admin,
    "POST",
    `${url(created.key)}/transition`,
    {
      version: fresh.version,
      statusId: inTest ? "status-story-test" : "status-story-creation-done",
    },
    200,
  );
  return { story, owner, tester, assignee, team, stream };
}

test("the explicit game-design designation survives renaming and drives rework and TQL together", async () => {
  const { story, stream, owner } = await createStory(true);
  const group = `/api/v1/guilds/${stream.id}`;
  const ownerId = async () =>
    (await get<{ owner: { id: string } | null }>(admin, `${url(story.key)}/rework`)).owner?.id;
  const matched = async () => (await search("owner = me()")).items.some((t) => t.key === story.key);
  await send(
    admin,
    "PATCH",
    url(story.key),
    { version: story.version, people: { customerId: null, assigneeIds: [] } },
    200,
  );
  // Neither a matching key nor a display name on a new guild is a grant.
  expect(await ownerId()).toBeUndefined();
  expect(await matched()).toBe(false);
  await send(qa, "PATCH", group, { isGameDesign: true }, 403);
  await send(admin, "PATCH", group, { isGameDesign: true }, 200);
  const renamed = await send(admin, "PATCH", group, { name: "Дизайн уровней", key: "Design" }, 200);
  expect(renamed).toMatchObject({ isGameDesign: true });
  expect(await ownerId()).toBe(owner);
  expect(await matched()).toBe(true);
  await send(admin, "PATCH", group, { isGameDesign: false }, 200);
  expect(await ownerId()).toBeUndefined();
  expect(await matched()).toBe(false);
});

test.each([true, false])(
  "game-design notifications follow the explicit designation after a rename (%s)",
  async (enabled) => {
    const { story, stream, tester } = await createStory(true);
    await send(
      admin,
      "PATCH",
      `/api/v1/guilds/${stream.id}`,
      { leadId: tester, isGameDesign: enabled, name: "Дизайн уровней", key: "Design" },
      200,
    );
    await app.db.prepare("UPDATE scheme_statuses SET responsible_roles=? WHERE id='status-story-done'").run('["gd"]');
    await send(qa, "POST", `${url(story.key)}/comments`, { body: "Проверка пройдена." }, 201);
    await send(
      admin,
      "POST",
      `${url(story.key)}/transition`,
      { version: (await ticket(story.key)).version, statusId: "status-story-done", outcome: "done" },
      200,
    );
    expect(
      (await notes(qa)).items.some(
        (n) => n.kind === "status_action_required" && n.entries.some((entry) => entry.to === "Done"),
      ),
    ).toBe(enabled);
  },
);

test("a retired decision option cannot be written into a bug or move it", async () => {
  const { story } = await createStory(true);
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    { version: story.version, title: "Звук пропадает", evidence: "После смены уровня" },
    200,
  );
  await app.db.prepare("DELETE FROM ticket_field_options WHERE id=?").run("field-bug-decision-before");
  await send(
    admin,
    "POST",
    `${url(bug.key)}/rework/decision`,
    { version: bug.version, decision: "before_acceptance" },
    422,
  );
  expect(await ticket(bug.key)).toMatchObject({ statusId: bug.statusId, version: bug.version });
});

test("YT-23 reports, decides, rejects in Test, verifies and finishes without moving backwards", async () => {
  const { story, assignee, tester, team, stream } = await createStory(true);
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    {
      version: story.version,
      title: "Камера дёргается при переключении",
      evidence: "Рывок при смене героя на верхней точке прыжка.",
    },
    200,
  );
  expect(bug).toMatchObject({ statusId: "status-bug-backlog", values: { team: team.id, stream: [stream.id] } });
  expect(bug.people.assignees).toEqual([]);
  const notified = (await notes(coder)).items.find(({ kind }) => kind === "bug_reported");
  expect(notified?.entries[0]).toMatchObject({ ticket: { key: bug.key }, feature: { key: story.key } });

  const finish = async (status: number) =>
    send<{ errors?: { message: string }[]; detail?: string }>(
      admin,
      "POST",
      `${url(story.key)}/transition`,
      { version: (await ticket(story.key)).version, statusId: "status-story-done", outcome: "done" },
      status,
    );
  expect(JSON.stringify(await finish(422))).toContain(bug.key);
  const decision = { version: bug.version, decision: "before_acceptance" };
  await send(qa, "POST", `${url(bug.key)}/rework/decision`, decision, 403);
  await send<Ticket>(admin, "POST", `${url(bug.key)}/rework/decision`, decision, 200);
  let current = await ticket(bug.key);
  expect(current).toMatchObject({
    statusId: "status-bug-to-do",
    people: { assignees: [{ id: assignee }], tester: { id: tester } },
  });
  expect((await notes(coder)).items.some((item) => item.kind === "rework_required")).toBe(true);
  expect((await get<{ items: { ticket: Ticket }[] }>(coder, "/api/v1/rework/mine")).items).toEqual(
    expect.arrayContaining([expect.objectContaining({ ticket: expect.objectContaining({ key: bug.key }) })]),
  );
  expect(JSON.stringify(await finish(422))).toContain(bug.key);
  expect(
    (await search("rework = true and foundIn = test and bugDecision = before_acceptance")).items.map(({ key }) => key),
  ).toContain(bug.key);
  expect((await search("owner = me()", coder)).items.map(({ key }) => key)).toContain(story.key);
  expect((await search("owner = me()")).items.map(({ key }) => key)).not.toContain(story.key);

  await send(coder, "POST", `${url(bug.key)}/comments`, { body: "Исправил скачок камеры." }, 201);
  current = await send<Ticket>(
    admin,
    "POST",
    `${url(bug.key)}/transition`,
    {
      version: current.version,
      statusId: "status-bug-test",
    },
    200,
  );
  await app.db.prepare("UPDATE scheme_statuses SET name=? WHERE id=?").run("Приёмка", current.statusId);
  const board = await send<{ id: string }>(
    admin,
    "POST",
    "/api/v1/boards",
    { name: "Review workflow", query: "", spaceId: "space-production" },
    201,
  );
  const view = await get<BoardView>(admin, "/api/v1/boards/" + board.id);
  expect(view.cards.find((c) => c.id === story.id)?.rework?.bugs).toContainEqual(
    expect.objectContaining({ id: bug.id, statusName: "Приёмка", inReview: true }),
  );
  const backwards = await send(
    admin,
    "POST",
    `${url(bug.key)}/transition`,
    { version: current.version, statusId: "status-bug-to-do" },
    422,
  );
  expect(backwards).toMatchObject({ code: "transition_blocked", errors: [{ field: "rework_test" }] });
  const deniedClose = async (actor: Client, outcome: string, reason: string) => {
    const blocked = await send(
      actor,
      "POST",
      `${url(bug.key)}/transition`,
      {
        version: current.version,
        statusId: "status-bug-done",
        outcome,
      },
      403,
    );
    expect(blocked).toMatchObject({ code: "forbidden", errors: [{ field: reason }] });
    expect(await ticket(bug.key)).toMatchObject({ version: current.version, statusId: "status-bug-test" });
  };
  await deniedClose(qa, "fixed", "rework_submission");
  await deniedClose(qa, "cancelled", "rework_owner");
  current = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: current.version }, 200);
  await deniedClose(coder, "fixed", "rework_tester");
  await send(qa, "POST", `${url(bug.key)}/rework/reject`, { version: current.version, comment: "" }, 400);
  const redo = { version: current.version, comment: "Рывок остался в прыжке." };
  current = await send<Ticket>(qa, "POST", `${url(bug.key)}/rework/reject`, redo, 200);
  expect(current.statusId).toBe("status-bug-test");
  await send(qa, "POST", `${url(bug.key)}/rework/reject`, redo, 409);
  expect((await search("fixState = waiting_fix and reworkRounds = 1")).items.map(({ key }) => key)).toContain(bug.key);

  current = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: current.version }, 200);
  await send(qa, "POST", `${url(bug.key)}/comments`, { body: "Повторная проверка прошла." }, 201);
  await send(
    qa,
    "POST",
    `${url(bug.key)}/transition`,
    {
      version: current.version,
      statusId: "status-bug-done",
      outcome: "fixed",
    },
    200,
  );
  await send(qa, "POST", `${url(story.key)}/comments`, { body: "Стори принята." }, 201);
  await finish(200);
  expect((await search("rework = true")).items.map(({ key }) => key)).not.toContain(bug.key);
});

test("a story with no required test can go directly from Creation Done to Done", async () => {
  const { story } = await createStory(false);
  const closed = await send<Ticket>(
    admin,
    "POST",
    `${url(story.key)}/transition`,
    {
      version: story.version,
      statusId: "status-story-done",
      outcome: "done",
    },
    200,
  );
  expect(closed).toMatchObject({ statusId: "status-story-done", outcome: "done" });
});

test.each(["no", "yes", "unset", "mandatory", "scheme-required"] as const)(
  "Story review %s respects the decision and mandatory rules after renaming statuses",
  async (decision) => {
    const { story } = await createStory(false);
    const done = "status-story-done";
    await app.db.prepare("UPDATE scheme_statuses SET name=? WHERE id=?").run("Готово к сдаче", story.statusId);
    await app.db.prepare("UPDATE scheme_statuses SET name=? WHERE id=?").run("Принято", done);
    const mandatory = [
      { kind: "people", role: "tester" },
      { kind: "comment", role: "tester" },
    ];
    const optional = [{ kind: "tester_if_required" }, { kind: "comment", role: "tester" }];
    await app.db
      .prepare("UPDATE scheme_statuses SET requirements=? WHERE id=?")
      .run(JSON.stringify(decision === "scheme-required" ? mandatory : optional), done);
    if (decision === "mandatory")
      await send(
        admin,
        "POST",
        "/api/v1/ticket-types/type-story/transition-rules",
        {
          name: "Required QA on selected stories",
          tagsAll: [],
          fieldsEqual: { test_required: "field-test-required-no" },
          statusIds: [done],
          requirements: mandatory,
        },
        200,
      );
    const updated = await send<Ticket>(
      admin,
      "PATCH",
      url(story.key),
      {
        version: story.version,
        people: { reviewerIds: [] },
        values: {
          test_required:
            decision === "unset" ? null : decision === "yes" ? "field-test-required-yes" : "field-test-required-no",
        },
      },
      200,
    );
    expect(updated.people.tester).toBeFalsy();
    const readiness = await get<{ choices: { statusId: string; outcome?: string; blockers: string[] }[] }>(
      admin,
      url(story.key) + "/transition-readiness",
    );
    const choice = readiness.choices.find((item) => item.statusId === done && item.outcome === "done");
    expect(choice).toBeDefined();
    if (decision === "no") expect(choice!.blockers).toEqual([]);
    else if (decision === "unset") expect(choice!.blockers).toEqual(["comment.tester"]);
    else if (decision === "yes")
      expect(choice!.blockers).toEqual(expect.arrayContaining(["tester_if_required", "comment.tester"]));
    else expect(choice!.blockers).toEqual(expect.arrayContaining(["people.tester", "comment.tester"]));
    await send(
      admin,
      "POST",
      url(story.key) + "/transition",
      {
        version: updated.version,
        statusId: done,
        outcome: "done",
      },
      decision === "no" ? 200 : 422,
    );
  },
);

test("a critical bug can be deferred, and a bug reported after Done is classified and can be closed as won't fix", async () => {
  const { story } = await createStory(true);
  const report = async (title: string) =>
    (
      await send<{ ticket: Ticket }>(
        qa,
        "POST",
        `${url(story.key)}/test-bugs`,
        {
          version: (await ticket(story.key)).version,
          title,
          evidence: "Повторяется при смене героя.",
          severity: "field-severity-critical",
        },
        200,
      )
    ).ticket;
  const deferred = await report("Критичный баг в Test");
  type View = { bugs: { ticket: Ticket; decision: string | null; suggestedDecision: string | null }[] };
  const state = await get<View>(admin, `${url(story.key)}/rework`);
  expect(state.bugs.find(({ ticket }) => ticket.key === deferred.key)).toMatchObject({
    decision: null,
    suggestedDecision: "before_acceptance",
  });
  const later = await send<Ticket>(
    admin,
    "POST",
    `${url(deferred.key)}/rework/decision`,
    {
      version: deferred.version,
      decision: "later",
    },
    200,
  );
  expect(later.statusId).toBe("status-bug-backlog");
  expect(later.relations.links).toEqual(
    expect.arrayContaining([expect.objectContaining({ ticket: expect.objectContaining({ key: story.key }) })]),
  );
  await send(qa, "POST", `${url(story.key)}/comments`, { body: "Фича принята, баг зафиксирован отдельно." }, 201);
  await send<Ticket>(
    admin,
    "POST",
    `${url(story.key)}/transition`,
    {
      version: (await ticket(story.key)).version,
      statusId: "status-story-done",
      outcome: "done",
    },
    200,
  );

  const escaped = await report("Баг после Done");
  const closed = await send<Ticket>(
    admin,
    "POST",
    `${url(escaped.key)}/rework/decision`,
    {
      version: escaped.version,
      decision: "wont_fix",
    },
    200,
  );
  expect(closed).toMatchObject({ statusId: "status-bug-done", outcome: "wont_fix" });
  expect((await search("foundIn = after_done and bugDecision = wont_fix")).items.map(({ key }) => key)).toContain(
    escaped.key,
  );
});

test("bugs reported from a hidden story inherit its visibility even if it changes later", async () => {
  const { story, tester, assignee } = await createStory(true);
  const restricted = await send<Ticket>(
    admin,
    "PUT",
    `${url(story.key)}/visibility`,
    {
      version: story.version,
      visibility: "hidden",
      allow: [{ kind: "person", id: tester }],
    },
    200,
  );
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    {
      version: restricted.version,
      title: "Скрытый баг",
      evidence: "Детали закрытой фичи.",
    },
    200,
  );
  expect((await coder.request("GET", url(bug.key))).statusCode).toBe(404);
  await send<Ticket>(
    admin,
    "PUT",
    `${url(story.key)}/visibility`,
    {
      version: (await ticket(story.key)).version,
      visibility: "hidden",
      allow: [
        { kind: "person", id: tester },
        { kind: "person", id: assignee },
      ],
    },
    200,
  );
  expect((await ticket(bug.key, coder)).title).toBe("Скрытый баг");
});

test("two reviewers retain all-review policy and must reconfirm each submitted fix without moving Test backwards", async () => {
  const { story, team, assignee } = await createStory(true);
  const second = (await signIn(app, { login: "olga" })).user;
  const secondId = (await get<Me>(second, "/api/v1/me")).user.id;
  const qaId = (await get<Me>(qa, "/api/v1/me")).user.id;
  await send(admin, "PATCH", `/api/v1/feature-teams/${team.id}`, { memberIds: [qaId, secondId, assignee] }, 200);
  const assigned = await send<Ticket>(
    admin,
    "PATCH",
    url(story.key),
    {
      version: story.version,
      reviewPolicy: "all",
      people: { reviewerIds: [qaId, secondId] },
    },
    200,
  );
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    {
      version: assigned.version,
      title: "Two-reviewer repeated fix",
      evidence: "Synthetic repeated verification",
    },
    200,
  );
  expect(bug.reviewPolicy).toBe("all");
  expect(bug.people.reviewers?.map((person) => person.id)).toEqual([qaId, secondId]);
  await send(
    admin,
    "POST",
    `${url(bug.key)}/rework/decision`,
    {
      version: bug.version,
      decision: "before_acceptance",
    },
    200,
  );
  let current = await ticket(bug.key);
  // Every old/new comment and fix shares one millisecond: ordering must still be correct.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  for (let round = 1; round <= 2; round++) {
    current = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: current.version }, 200);
    expect(current.statusId).toBe("status-bug-test");
    for (const reviewer of [qa, second]) {
      expect(
        (await notes(reviewer)).items.some(
          (note) => note.kind === "rework_ready" && note.tickets.some((t) => t.key === bug.key),
        ),
      ).toBe(true);
      await send(reviewer, "POST", `${url(bug.key)}/comments`, { body: `Reviewed old attempt ${round}` }, 201);
    }
    current = await send<Ticket>(
      round === 1 ? qa : second,
      "POST",
      `${url(bug.key)}/rework/reject`,
      {
        version: current.version,
        comment: `Still failing attempt ${round}`,
      },
      200,
    );
    expect(current.statusId).toBe("status-bug-test");
  }
  current = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: current.version }, 200);
  const close = (actor: Client, status: number) =>
    send<Ticket>(
      actor,
      "POST",
      `${url(bug.key)}/rework/close`,
      {
        version: current.version,
        comment: "Verified the latest submitted fix",
      },
      status,
    );
  await close(qa, 422); // Previous attempts and one fresh reviewer cannot approve an all-review fix.
  await send(second, "POST", `${url(bug.key)}/comments`, { body: "Second reviewer accepts latest fix" }, 201);
  await close(qa, 200);
  expect(
    (await get<{ bugs: { reworkRounds: number }[] }>(admin, `${url(story.key)}/rework`)).bugs[0]?.reworkRounds,
  ).toBe(2);
});

test("ordinary owner changes bug decisions twice without losing masked historical values", async () => {
  const { story, tester } = await createStory(true);
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    {
      version: (await ticket(story.key)).version,
      title: "Retained masked severity",
      evidence: "Synthetic retained value",
      severity: "field-severity-critical",
    },
    200,
  );
  // The original assignee is no longer the decision maker, even for an existing bug.
  const reassigned = await send<Ticket>(
    admin,
    "PATCH",
    url(story.key),
    { version: (await ticket(story.key)).version, people: { assigneeIds: [tester] } },
    200,
  );
  expect(reassigned.people.owner?.id).toBe(tester);
  expect(await app.db.prepare("SELECT owner_id FROM ticket_rework WHERE ticket_id=?").get(story.id)).toBeUndefined();
  // Synthetic historical data and masks; no global role or real grant changes.
  await app.db
    .prepare(
      "INSERT INTO field_masks(field_id,profile_id) SELECT 'field-severity',id FROM access_profiles WHERE id NOT IN (SELECT profile_id FROM field_masks WHERE field_id='field-severity')",
    )
    .run();
  expect((await ticket(bug.key, qa)).masked).toContain("severity");
  let current = await ticket(bug.key, qa);
  for (const decision of ["before_acceptance", "later", "before_acceptance", "later"] as const) {
    await send(coder, "POST", `${url(bug.key)}/rework/decision`, { version: current.version, decision }, 403);
    current = await send<Ticket>(
      qa,
      "POST",
      `${url(bug.key)}/rework/decision`,
      { version: current.version, decision },
      200,
    );
    expect(current.values.severity).toBeUndefined();
    expect((await ticket(bug.key)).values.severity).toBe("field-severity-critical");
    expect((await ticket(story.key)).statusId).toBe("status-story-test");
  }
  const history = await get<{ items: { field: string }[] }>(admin, `${url(bug.key)}/history`);
  expect(history.items.filter((entry) => entry.field === "values.bug_decision")).toHaveLength(4);
});

test("historical rework without a submission record uses its last fix boundary and retains previous comments", async () => {
  const { story, tester } = await createStory(true);
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    {
      version: story.version,
      title: "Historical submitted fix",
      evidence: "Synthetic old-format card",
    },
    200,
  );
  const decided = await send<Ticket>(
    admin,
    "POST",
    `${url(bug.key)}/rework/decision`,
    {
      version: bug.version,
      decision: "before_acceptance",
    },
    200,
  );
  await app.db.prepare("UPDATE tickets SET status_id='status-bug-test',status_changed_at=100 WHERE id=?").run(bug.id);
  await app.db.prepare("UPDATE ticket_rework SET fix_state='waiting_review' WHERE ticket_id=?").run(bug.id);
  const { historyService } = await import("../src/tickets/history.js");
  await historyService(app.db).record(
    bug.id,
    { id: null, name: null, source: "system" },
    [
      {
        field: "fixState",
        from: { raw: "waiting_fix", text: "waiting_fix" },
        to: { raw: "waiting_review", text: "waiting_review" },
      },
    ],
    200,
  );
  const add = async (id: string, at: number) =>
    app.db
      .prepare("INSERT INTO ticket_comments(id,ticket_id,author_id,author_name,body,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, bug.id, tester, "Historical reviewer", "Retained historical review", at);
  await add("historical-review-before-fix", 199);
  const finish = (status: number) =>
    send(
      qa,
      "POST",
      `${url(bug.key)}/transition`,
      {
        version: decided.version,
        statusId: "status-bug-done",
        outcome: "fixed",
      },
      status,
    );
  await finish(422);
  await add("historical-review-after-fix", 201);
  await finish(200);
  expect(await app.db.prepare("SELECT id FROM ticket_comments WHERE ticket_id=? ORDER BY id").all(bug.id)).toEqual([
    { id: "historical-review-after-fix" },
    { id: "historical-review-before-fix" },
  ]);
});

test("rework actions retain status roles after every visible status is renamed", async () => {
  const { story } = await createStory(true);
  await app.db.prepare("UPDATE scheme_statuses SET name=id").run();
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    { version: story.version, title: "Renamed workflow", evidence: "Repeatable observation" },
    200,
  );
  expect(bug.statusId).toBe("status-bug-backlog");
  const assigned = await send<Ticket>(
    admin,
    "POST",
    `${url(bug.key)}/rework/decision`,
    { version: bug.version, decision: "before_acceptance" },
    200,
  );
  expect(assigned.statusId).toBe("status-bug-to-do");
  const fixed = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: assigned.version }, 200);
  expect(fixed.statusId).toBe("status-bug-test");
});

test("custom feature and bug types report configured severity options without legacy keys", async () => {
  const { story } = await createStory(true);
  await app.db.prepare("UPDATE ticket_types SET key=? WHERE id=?").run("custom_feature", "type-story");
  await app.db.prepare("UPDATE ticket_types SET key=? WHERE id=?").run("custom_bug", "type-bug");
  await app.db
    .prepare("INSERT INTO ticket_field_options(id,field_id,label,position) VALUES(?,?,?,10)")
    .run("custom-severity", "field-severity", "New urgent");
  const full = await ticket(story.key);
  expect(full.reworkAvailable).toBe(true);
  const view = await get<{ severityOptions: { id: string; label: string }[] }>(qa, `${url(story.key)}/rework`);
  expect(view.severityOptions).toContainEqual({ id: "custom-severity", label: "New urgent" });
  const { ticket: created } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    `${url(story.key)}/test-bugs`,
    { version: story.version, title: "Custom types", evidence: "Observed", severity: "custom-severity" },
    200,
  );
  expect(created.values.severity).toBe("custom-severity");
  expect(created.reworkAvailable).toBe(true);
});

test("a second active assignee gets the test bug notification and can decide without a separate owner", async () => {
  const { story, owner, assignee } = await createStory(true);
  const path = "/api/v1/ticket-types/type-story/workflow-bindings";
  const rules = (await admin.request("GET", path)).json();
  rules.type.owner.sources = ["assignees"];
  await send(admin, "PUT", path, rules, 200);
  const changed = await send<Ticket>(
    admin,
    "PATCH",
    url(story.key),
    { version: story.version, people: { assigneeIds: [owner, assignee] } },
    200,
  );
  const { ticket: bug } = await send<{ ticket: Ticket }>(
    qa,
    "POST",
    url(story.key) + "/test-bugs",
    { version: changed.version, title: "Замечание", evidence: "Два исполнителя" },
    200,
  );
  for (const person of [admin, coder])
    expect((await notes(person)).items.some((n) => n.kind === "bug_reported")).toBe(true);
  const input = { version: bug.version, decision: "later" };
  await send(qa, "POST", url(bug.key) + "/rework/decision", input, 403);
  await send(coder, "POST", url(bug.key) + "/rework/decision", input, 200);
});
