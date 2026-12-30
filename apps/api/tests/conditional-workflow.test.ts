import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket, TicketTemplate, TicketType, Space, StatusScheme, TransitionReadiness } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());

test("template tags activate configured completion checks permanently even after labels are removed", () =>
  exerciseCompletion());
test("only one explicitly designated Task qualifies, independent of other linked attempts", () =>
  exerciseCompletion("approved-candidate"));

async function exerciseCompletion(singleTagged?: string) {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const get = async <T>(path: string) => (await admin.request("GET", path)).json() as T;
  const send = async (client: Client, method: string, path: string, body: unknown) =>
    client.request(method, path, body, await csrf(client));
  const types = (await get<{ items: TicketType[] }>("/api/v1/ticket-types")).items;
  const story = types.find((type) => type.key === "story")!;
  const task = types.find((type) => type.key === "task")!;
  const space = (await get<{ items: Space[] }>("/api/v1/spaces")).items.find((item) => item.slug === "core")!;
  const flow = await get<StatusScheme>(`/api/v1/ticket-types/${story.id}/scheme?spaceId=${space.id}`);
  const done = flow.statuses.find((status) => status.category === "done")!;
  await app.db.prepare("UPDATE scheme_statuses SET requirements='[]' WHERE id=?").run(done.id);
  const link = (await app.db.prepare("SELECT id FROM link_types ORDER BY id LIMIT 1").get()) as { id: string };
  const rule = {
    name: "Synthetic conditional QA",
    tagsAll: ["synthetic-release"],
    fieldsEqual: {},
    statusIds: [done.id],
    requirements: [
      { kind: "field", fieldKey: "feature_goal" },
      {
        kind: "linked_complete",
        linkTypeId: link.id,
        direction: "out",
        requiredFields: ["feature_goal"],
        ...(singleTagged ? { singleTagged, targetTypeId: task.id } : {}),
      },
    ],
  };
  expect((await send(admin, "POST", `/api/v1/ticket-types/${story.id}/transition-rules`, rule)).statusCode).toBe(200);
  const member = (await signIn(app, { login: "anna" })).user;
  expect((await send(member, "POST", `/api/v1/ticket-types/${story.id}/transition-rules`, rule)).statusCode).toBe(403);
  const createTemplate = async (name: string, tags: string[]) => {
    const response = await send(admin, "POST", `/api/v1/ticket-types/${story.id}/templates`, {
      name,
      tags,
      description: "## Criteria",
      values: { feature_goal: "Goal" },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as TicketTemplate;
  };
  const releaseTemplate = await createTemplate("Synthetic release template", ["synthetic-release"]);
  const ordinaryTemplate = await createTemplate("Synthetic ordinary template", []);
  expect(releaseTemplate.tags).toEqual(["synthetic-release"]);
  const create = async (typeId: string, templateId?: string) => {
    const response = await send(admin, "POST", "/api/v1/tickets", {
      typeId,
      spaceId: space.id,
      title: "Synthetic conditional workflow",
      ...(templateId ? { templateId } : {}),
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Ticket;
  };
  const release = await create(story.id, releaseTemplate.id);
  expect(release.tags).toEqual(["synthetic-release"]);
  const stripped = await send(admin, "PATCH", `/api/v1/tickets/${release.key}`, { version: release.version, tags: [] });
  expect(stripped.statusCode).toBe(200);
  const current = stripped.json() as Ticket;
  const transition = {
    version: current.version,
    statusId: done.id,
    outcome: done.outcomes.find((item) => item !== "cancelled"),
  };
  const readiness = async () => {
    const response = await admin.request("GET", `/api/v1/tickets/${release.key}/transition-readiness`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    const result = response.json<TransitionReadiness>();
    expect(result).toMatchObject({ version: current.version, statusId: current.statusId });
    expect(result.choices.some((item) => item.statusId === current.statusId || item.outcome === "cancelled")).toBe(
      false,
    );
    return result.choices.find((item) => item.statusId === done.id && item.outcome === transition.outcome)?.blockers;
  };
  expect(await readiness()).toContain("linked_complete");
  expect((await send(admin, "POST", `/api/v1/tickets/${release.key}/transition`, transition)).statusCode).toBe(422);
  const cancelled = await send(admin, "POST", `/api/v1/tickets/${release.key}/cancel`, {
    version: current.version,
    reason: "Неактуально",
  });
  expect(cancelled.statusCode, cancelled.body).toBe(422);
  expect(cancelled.json().errors).toContainEqual(expect.objectContaining({ field: "linked_complete" }));
  const work = await create(task.id);
  await app.db
    .prepare("INSERT INTO ticket_links(id,from_id,to_id,type_id,created_by,created_at) VALUES(?,?,?,?,?,?)")
    .run(
      "synthetic-conditional-link",
      release.id,
      work.id,
      link.id,
      (await get<{ user: { id: string } }>("/api/v1/me")).user.id,
      Date.now(),
    );
  expect((await send(admin, "POST", `/api/v1/tickets/${release.key}/transition`, transition)).statusCode).toBe(422);
  const workFlow = await get<StatusScheme>(`/api/v1/ticket-types/${task.id}/scheme?spaceId=${space.id}`);
  const workDone = workFlow.statuses.find((item) => item.category === "done")!;
  await app.db.prepare("UPDATE tickets SET status_id=?,outcome=?,field_values=? WHERE id=?").run(
    workDone.id,
    workDone.outcomes.find((item) => item !== "cancelled"),
    JSON.stringify({ feature_goal: "Version v1 verified and delivered" }),
    work.id,
  );
  if (singleTagged) {
    expect(await readiness()).toContain("linked_complete");
    const other = await create(task.id);
    await app.db
      .prepare(
        "INSERT INTO ticket_links(id,from_id,to_id,type_id,created_by,created_at) SELECT ?,from_id,?,type_id,created_by,created_at FROM ticket_links WHERE id=?",
      )
      .run("second-attempt", other.id, "synthetic-conditional-link");
    await app.db
      .prepare("UPDATE tickets SET tags=? WHERE id IN (?,?)")
      .run(JSON.stringify([singleTagged.toUpperCase()]), work.id, other.id);
    expect(await readiness()).toContain("linked_complete");
    await app.db.prepare("UPDATE tickets SET tags='[]' WHERE id=?").run(other.id);
    for (const outcome of [null, "cancelled"]) {
      await app.db.prepare("UPDATE tickets SET outcome=? WHERE id=?").run(outcome, work.id);
      expect(await readiness()).toContain("linked_complete");
    }
    await app.db.prepare("UPDATE tickets SET outcome=? WHERE id=?").run(
      workDone.outcomes.find((item) => item !== "cancelled"),
      work.id,
    );
  }
  expect(await readiness()).toEqual([]);
  expect((await send(admin, "POST", `/api/v1/tickets/${release.key}/transition`, transition)).statusCode).toBe(200);
  const ordinary = await create(story.id, ordinaryTemplate.id);
  expect(
    (
      await send(admin, "POST", `/api/v1/tickets/${ordinary.key}/transition`, {
        ...transition,
        version: ordinary.version,
      })
    ).statusCode,
  ).toBe(200);
}

test("field-triggered checks survive reasoned requirement changes and cannot be bypassed by type conversion", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const get = async <T>(path: string) => (await admin.request("GET", path)).json() as T;
  const send = async (method: string, path: string, body: unknown) =>
    admin.request(method, path, body, await csrf(admin));
  const types = (await get<{ items: TicketType[] }>("/api/v1/ticket-types")).items;
  const story = types.find((type) => type.key === "story")!;
  const task = types.find((type) => type.key === "task")!;
  const space = (await get<{ items: Space[] }>("/api/v1/spaces")).items.find((item) => item.slug === "core")!;
  const template = await send("POST", `/api/v1/ticket-types/${story.id}/templates`, {
    name: "Synthetic field-triggered template",
    values: { feature_goal: "CriticalCompletion" },
  });
  expect(template.statusCode).toBe(201);
  const created = await send("POST", "/api/v1/tickets", {
    typeId: story.id,
    spaceId: space.id,
    templateId: template.json().id,
    title: "Synthetic sticky fields",
  });
  const ticket = created.json() as Ticket;
  const flow = await get<StatusScheme>(`/api/v1/ticket-types/${story.id}/scheme?spaceId=${space.id}`);
  const frozen = flow.statuses.find((status) => status.freezeRequirements)!;
  const done = flow.statuses.find((status) => status.category === "done")!;
  await app.db.prepare("UPDATE scheme_statuses SET requirements='[]' WHERE id=?").run(done.id);
  const rule = await send("POST", `/api/v1/ticket-types/${story.id}/transition-rules`, {
    name: "Synthetic sticky fields",
    tagsAll: [],
    fieldsEqual: { feature_goal: "CriticalCompletion" },
    statusIds: [done.id],
    requirements: [{ kind: "field", fieldKey: "specification" }],
  });
  expect(rule.statusCode).toBe(200);
  await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(frozen.id, ticket.id);
  const changed = await send("POST", `/api/v1/tickets/${ticket.key}/change-requirements`, {
    version: ticket.version,
    description: ticket.description.replace("CriticalCompletion", ""),
    reason: "Synthetic requirement revision",
  });
  expect(changed.statusCode, changed.body).toBe(200);
  const current = changed.json() as Ticket;
  expect(current.values.feature_goal).toBeUndefined();
  const blocked = await send("POST", `/api/v1/tickets/${ticket.key}/transition`, {
    version: current.version,
    statusId: done.id,
    outcome: done.outcomes.find((item) => item !== "cancelled"),
  });
  expect(blocked.statusCode).toBe(422);
  expect(blocked.json().errors).toContainEqual(expect.objectContaining({ field: "values.specification" }));
  const taskFlow = await get<StatusScheme>(`/api/v1/ticket-types/${task.id}/scheme?spaceId=${space.id}`);
  const taskDone = taskFlow.statuses.find((status) => status.category === "done")!;
  const conversion = await send("POST", `/api/v1/tickets/${ticket.key}/change-type`, {
    version: current.version,
    typeId: task.id,
    statusId: taskDone.id,
  });
  expect(conversion.statusCode).toBe(422);
  expect((await get<Ticket>(`/api/v1/tickets/${ticket.key}`)).typeId).toBe(story.id);
});

test("entry hints use current rights, omit hidden names and have no side effects", async () => {
  app = await createTestApp();
  await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
  const admin = (await signIn(app, { login: "admin" })).user;
  const member = (await signIn(app, { login: "ben" })).user;
  const send = async (client: Client, method: string, path: string, body: unknown) =>
    client.request(method, path, body, await csrf(client));
  const created = await send(admin, "POST", "/api/v1/tickets", {
    title: "Preview before dragging",
    typeId: "type-task",
    spaceId: "space-core",
  });
  expect(created.statusCode, created.body).toBe(201);
  const ticket = created.json<Ticket>();
  const path = "/api/v1/tickets/" + ticket.key;
  const statusId = "status-task-creation";
  await app.db
    .prepare("UPDATE scheme_statuses SET requirements=? WHERE id=?")
    .run(JSON.stringify([{ kind: "field", fieldKey: "estimate_days" }, { kind: "description" }]), statusId);
  const read = (user: Client) => user.request("GET", path + "/transition-readiness");
  const userId = (await member.request("GET", "/api/v1/me")).json().user.id;
  const grant = async (profileId: string) => {
    const changed = await send(admin, "POST", "/api/v1/access/grants", {
      subject: { kind: "person", id: userId },
      place: { spaceId: ticket.spaceId, branchKey: null, fieldKey: null, fieldValue: null },
      profileId,
    });
    expect(changed.statusCode, changed.body).toBe(201);
  };
  expect((await read(member)).statusCode).toBe(404);
  await grant("profile-reader");
  expect((await read(member)).statusCode).toBe(403);
  await grant("profile-member");
  const mask = await send(admin, "PUT", "/api/v1/access/masks/field-estimate-days", {
    profileIds: ["profile-reader", "profile-member"],
  });
  expect(mask.statusCode, mask.body).toBe(204);
  const history = (await admin.request("GET", path + "/history")).json();
  const hint = await read(member);
  expect(hint.statusCode, hint.body).toBe(200);
  expect(hint.body).not.toContain("estimate_days");
  const blockers = (value: TransitionReadiness) =>
    value.choices.find((choice) => choice.statusId === statusId)?.blockers;
  expect(blockers(hint.json())).toEqual(["hidden", "description"]);
  expect(blockers((await read(admin)).json())).toEqual(["values.estimate_days", "description"]);
  expect((await admin.request("GET", path + "/history")).json()).toEqual(history);
  expect((await admin.request("GET", path)).json().version).toBe(ticket.version);
  const denied = await send(member, "POST", path + "/transition", { version: ticket.version, statusId });
  expect(denied.statusCode, denied.body).toBe(422);
  expect(denied.body).not.toContain("estimate_days");
  expect((await admin.request("GET", path)).json().version).toBe(ticket.version);
});
