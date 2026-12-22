import { grantScenarioRights } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppNotification, Me, SearchResult, Ticket, TicketSummary } from "@yourtask/contracts";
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
afterEach(async () => app?.close());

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
const search = (query: string) =>
  get<SearchResult<TicketSummary>>(admin, `/api/v1/search?q=${encodeURIComponent(query)}`);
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
  await send(admin, "PATCH", url(story.key), { version: story.version, people: { customerId: null } }, 200);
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
  const notified = (await notes(admin)).items.find(({ kind }) => kind === "bug_reported");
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
  await send(coder, "POST", `${url(bug.key)}/rework/decision`, decision, 403);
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
  expect((await search("owner = me()")).items.map(({ key }) => key)).toContain(story.key);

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
  current = await send<Ticket>(coder, "POST", `${url(bug.key)}/rework/fix`, { version: current.version }, 200);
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
