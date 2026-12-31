import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { grantScenarioRights, makeReader } from "./scenario-rights.js";

let app: FastifyInstance;
let admin: Client;
let member: Client;
let owner: string;
let story: Ticket;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  member = (await signIn(app, { login: "anna" })).user;
  owner = (await member.request("GET", "/api/v1/me")).json().user.id;
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      title: "Owner in standard people",
      typeId: "type-story",
      spaceId: "space-production",
    },
    await csrf(admin),
  );
  expect(created.statusCode, created.body).toBe(201);
  story = created.json();
});
afterEach(async () => {
  await app?.close();
});
const url = () => `/api/v1/tickets/${story.key}`;
const patch = async (person: Client, body: unknown) => person.request("PATCH", url(), body, await csrf(person));

test("the sole assignee follows A → B in the ticket, test bugs and TQL without a separate owner write", async () => {
  const second = (await admin.request("GET", "/api/v1/me")).json().user.id;
  const inMine = async () => {
    const r = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent("owner = me()"));
    expect(r.statusCode, r.body).toBe(200);
    return r.json().items.some((item: Ticket) => item.key === story.key);
  };
  let version = story.version;
  for (const id of [owner, second]) {
    const r = await patch(admin, { version, people: { assigneeIds: [id] } });
    expect(r.statusCode, r.body).toBe(200);
    const current = r.json<Ticket>();
    expect(current.people.owner?.id).toBe(id);
    expect(current.canSetOwner).toBe(false);
    expect((await admin.request("GET", url())).json().people.owner.id).toBe(id);
    expect((await admin.request("GET", `${url()}/rework`)).json().owner.id).toBe(id);
    expect(await inMine()).toBe(id === second);
    version = current.version;
  }
  expect(await app.db.prepare("SELECT owner_id FROM ticket_rework WHERE ticket_id=?").get(story.id)).toBeUndefined();
  const conflicting = await patch(admin, { version, people: { ownerId: owner } });
  expect(conflicting.statusCode).toBe(422);
  expect((await admin.request("GET", url())).json().version).toBe(version);
});

test("the legacy owner stays a fallback for multiple, inactive or missing assignees", async () => {
  const second = (await admin.request("GET", "/api/v1/me")).json().user.id;
  await app.db.prepare("INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?)").run(story.id, second);
  let version = story.version;
  for (const assigneeIds of [[owner], [owner, second], [], [owner]]) {
    const r = await patch(admin, { version, people: { assigneeIds } });
    expect(r.statusCode, r.body).toBe(200);
    const saved = r.json<Ticket>();
    const automatic = assigneeIds.length === 1;
    expect(saved.people.owner?.id).toBe(automatic ? owner : second);
    expect(saved.canSetOwner).toBe(!automatic);
    const mine = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent("owner = me()"));
    expect(mine.json().items.some((item: Ticket) => item.key === story.key)).toBe(!automatic);
    version = saved.version;
  }
  await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(owner);
  expect((await admin.request("GET", url())).json().people.owner.id).toBe(second);
  const mine = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent("owner = me()"));
  expect(mine.json().items.some((item: Ticket) => item.key === story.key)).toBe(true);
});

test("owner and ordinary properties save in one version with history, assignment notification and rework projection", async () => {
  expect(story.people.owner).toBeNull();
  expect(story.canSetOwner).toBe(true);
  const saved = await patch(admin, {
    version: story.version,
    priority: "high",
    people: { ownerId: owner, assigneeIds: [owner] },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const updated = saved.json<Ticket>();
  expect(updated.version).toBe(story.version + 1);
  expect(updated.people.owner?.id).toBe(owner);
  expect(updated.people.assignees.map((p) => p.id)).toEqual([owner]);
  expect(updated.priority).toBe("high");
  expect((await admin.request("GET", `${url()}/rework`)).json().owner.id).toBe(owner);
  const history = (await app.db
    .prepare("SELECT field,from_value,to_value,source FROM ticket_history WHERE ticket_id=? AND field='owner'")
    .get(story.id)) as { from_value: string | null; to_value: string; source: string };
  expect(history.from_value).toBeNull();
  expect(JSON.parse(history.to_value)).toMatchObject({ raw: owner });
  expect(history.source).toBe("person");
  expect(
    (await member.request("GET", "/api/v1/notifications"))
      .json()
      .items.some((note: { kind: string }) => note.kind === "assigned"),
  ).toBe(true);
  const stale = await patch(admin, { version: story.version, people: { ownerId: null } });
  expect(stale.statusCode).toBe(409);
  expect((await admin.request("GET", url())).json().people.owner.id).toBe(owner);
});

test("a scoped editor can set the owner without being the owner, PM or assignee manager", async () => {
  await makeReader(app, member, story.spaceId);
  await grantScenarioRights(admin, member, story.spaceId, { edit: ["all"] });
  const visible = (await member.request("GET", url())).json<Ticket>();
  expect(visible.permissions.assign).toBe(false);
  expect(visible.canSetOwner).toBe(true);
  const saved = await patch(member, { version: visible.version, people: { ownerId: owner } });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().people.owner.id).toBe(owner);
});

test("assignment rights alone cannot change owner or commit unrelated edits", async () => {
  await makeReader(app, member, story.spaceId);
  await grantScenarioRights(admin, member, story.spaceId, { assign: ["all"] });
  const visible = (await member.request("GET", url())).json<Ticket>();
  expect(visible.canSetOwner).toBe(false);
  const denied = await patch(member, { version: visible.version, priority: "high", people: { ownerId: owner } });
  expect(denied.statusCode, denied.body).toBe(403);
  const unchanged = (await admin.request("GET", url())).json<Ticket>();
  expect(unchanged.version).toBe(story.version);
  expect(unchanged.priority).toBe(story.priority);
  expect(unchanged.people.owner).toBeNull();
});

test("current owner can edit with both rights; clearing restores customer fallback and legacy endpoint remains compatible", async () => {
  await grantScenarioRights(admin, member, story.spaceId, { edit: ["all"], assign: ["all"] });
  const adminId = (await admin.request("GET", "/api/v1/me")).json().user.id;
  let response = await patch(admin, { version: story.version, people: { ownerId: owner, customerId: adminId } });
  expect(response.statusCode).toBe(200);
  const assigned = response.json<Ticket>();
  expect((await member.request("GET", url())).json().canSetOwner).toBe(true);
  response = await patch(member, { version: assigned.version, people: { ownerId: null } });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().people.owner.id).toBe(adminId);
  const legacy = await admin.request(
    "PUT",
    `${url()}/owner`,
    { version: response.json().version, ownerId: owner },
    await csrf(admin),
  );
  expect(legacy.statusCode, legacy.body).toBe(200);
  expect(legacy.json().owner.id).toBe(owner);
});

test("invalid owner rejects the entire save", async () => {
  const invalid = await patch(admin, { version: story.version, priority: "high", people: { ownerId: "missing" } });
  expect(invalid.statusCode).toBe(400);
  const unchanged = (await admin.request("GET", url())).json<Ticket>();
  expect(unchanged.version).toBe(story.version);
  expect(unchanged.priority).toBe(story.priority);
});

test("team PM can change owner with both rights; inactive owners are rejected atomically", async () => {
  await grantScenarioRights(admin, member, story.spaceId, { edit: ["all"], assign: ["all"] });
  await app.db
    .prepare("INSERT INTO feature_teams(id,name,pm_id,created_at,updated_at) VALUES ('owner-team','Owner team',?,1,1)")
    .run(owner);
  await app.db
    .prepare("UPDATE tickets SET field_values=? WHERE id=?")
    .run(JSON.stringify({ team: "owner-team" }), story.id);
  expect((await member.request("GET", url())).json().canSetOwner).toBe(true);
  const saved = await patch(member, { version: story.version, people: { ownerId: owner } });
  expect(saved.statusCode, saved.body).toBe(200);
  const coder = (await signIn(app, { login: "ben" })).user;
  const inactive = (await coder.request("GET", "/api/v1/me")).json().user.id;
  await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(inactive);
  const denied = await patch(member, {
    version: saved.json().version,
    priority: "high",
    people: { ownerId: inactive },
  });
  expect(denied.statusCode, denied.body).toBe(422);
  const unchanged = (await admin.request("GET", url())).json<Ticket>();
  expect(unchanged.version).toBe(saved.json().version);
  expect(unchanged.people.owner?.id).toBe(owner);
  expect(unchanged.priority).toBe(story.priority);
});

test("active assignees are the only owners in the configured workflow, including search and legacy writes", async () => {
  const binding = "/api/v1/ticket-types/type-story/workflow-bindings";
  const config = (await admin.request("GET", binding)).json();
  config.type.owner.sources = ["assignees", "customer"];
  expect((await admin.request("PUT", binding, config, await csrf(admin))).statusCode).toBe(400);
  config.type.owner.sources = ["assignees"];
  const update = await admin.request("PUT", binding, config, await csrf(admin));
  expect(update.statusCode, update.body).toBe(200);
  const old = (await admin.request("GET", "/api/v1/me")).json().user.id;
  await app.db.prepare("INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?)").run(story.id, old);
  let version = story.version;
  const matches = async (query: string) => {
    const response = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent(query));
    expect(response.statusCode, response.body).toBe(200);
    return response.json().items.some((item: Ticket) => item.key === story.key);
  };
  for (const assigneeIds of [[owner, old], [owner], [], [old, owner]]) {
    const changed = await patch(admin, { version, people: { assigneeIds, customerId: old } });
    expect(changed.statusCode, changed.body).toBe(200);
    const saved = changed.json<Ticket>();
    version = saved.version;
    expect(saved.people.owners?.map((p) => p.id)).toEqual(assigneeIds);
    expect(saved.people.owner?.id ?? null).toEqual(assigneeIds.length === 1 ? owner : null);
    expect(saved.canSetOwner).toBe(false);
    expect(await matches("owner = me()")).toBe(assigneeIds.includes(old));
    expect(await matches("owner is empty")).toBe(!assigneeIds.length);
    expect((await patch(admin, { version, people: { ownerId: old } })).statusCode).toBe(422);
    expect(
      (await admin.request("PUT", url() + "/owner", { version, ownerId: old }, await csrf(admin))).statusCode,
    ).toBe(422);
  }
  await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(owner);
  expect((await admin.request("GET", url())).json().people.owners).toMatchObject([{ id: old }]);
  expect((await admin.request("GET", url() + "/rework")).json().owners).toMatchObject([{ id: old }]);
  expect(await matches("owner = me()")).toBe(true);
});
