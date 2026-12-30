import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { historyService } from "../src/tickets/history.js";
import { grantManagement } from "./role-fixtures.js";
const pair = generateKeyPairSync("ed25519");
const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
function assertion(scope = "work:write", sub = "ys-test-admin") {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const content =
    encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" }) +
    "." +
    encode({
      iss: "yourdash",
      aud: scope === "work:read" ? "urn:yourtask:yourdash:work" : "urn:yourtask:yourdash:work-write",
      scope,
      sub,
      iat: now,
      exp: now + 45,
    });
  return "Bearer " + content + "." + sign(null, Buffer.from(content), pair.privateKey).toString("base64url");
}
let app: FastifyInstance;
afterEach(async () => app?.close());
async function fixture() {
  app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
  const admin = (await signIn(app, { login: "admin" })).user;
  const send = async (method: string, path: string, body: unknown) => {
    const response = await admin.request(method, path, body, await csrf(admin));
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  };
  const create = async (title: string, typeId = "type-task", spaceId = "space-core") =>
    send("POST", "/api/v1/tickets", { spaceId, typeId, title }) as Promise<Ticket>;
  const get = async (key: string) => (await admin.request("GET", "/api/v1/tickets/" + key)).json() as Ticket;
  const command = (payload: object, scope = "work:write", sub = "ys-test-admin") =>
    app.inject({
      method: "POST",
      url: "/api/v1/integrations/yourdash/commands",
      headers: { authorization: assertion(scope, sub) },
      payload,
    });
  const read = (path: string, sub = "ys-test-admin") =>
    app.inject({
      url: "/api/v1/integrations/yourdash/" + path,
      headers: { authorization: assertion("work:read", sub) },
    });
  return { admin, send, create, get, command, read };
}
test("roadmap field commands preserve ordinary validators, masks, scope and optimistic concurrency", async () => {
  const f = await fixture();
  const ticket = await f.create("Synthetic editor");
  const team = await f.send("POST", "/api/v1/feature-teams", { name: "Synthetic FT", key: "EDITFT" });
  const guild = await f.send("POST", "/api/v1/guilds", { name: "Synthetic guild", key: "EDITGUILD" });
  const options = await f.read("planning-options");
  expect(options.statusCode, options.body).toBe(200);
  expect(options.json().spaces.map((s: { id: string }) => s.id)).toContain("space-core");
  const detail = await f.read("tickets/" + ticket.key);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(detail.json().planning.fields.map((field: { key: string }) => field.key)).toEqual(
    expect.arrayContaining(["due_date", "team", "stream", "estimate_days"]),
  );
  let current = ticket;
  for (const [fieldKey, value] of [
    ["due_date", "2030-01-31"],
    ["estimate_days", 2.5],
    ["team", team.id],
    ["stream", [guild.id]],
  ] as const) {
    const response = await f.command({ action: "field", key: ticket.key, version: current.version, fieldKey, value });
    expect(response.statusCode, response.body).toBe(200);
    current = response.json();
    expect(current.values[fieldKey]).toEqual(value);
  }
  const stale = await f.command({
    action: "field",
    key: ticket.key,
    version: ticket.version,
    fieldKey: "estimate_days",
    value: 4,
  });
  expect(stale.statusCode).toBe(409);
  const invalid = await f.command({
    action: "field",
    key: ticket.key,
    version: current.version,
    fieldKey: "estimate_days",
    value: -1,
  });
  expect(invalid.statusCode).toBe(400);
  expect((await f.get(ticket.key)).version).toBe(current.version);
  expect(
    (
      await f.command(
        { action: "field", key: ticket.key, version: current.version, fieldKey: "estimate_days", value: 4 },
        "work:read",
      )
    ).statusCode,
  ).toBe(401);
  await app.db
    .prepare(
      "INSERT INTO field_masks(field_id,profile_id) SELECT 'field-estimate-days',id FROM access_profiles WHERE id NOT IN (SELECT profile_id FROM field_masks WHERE field_id='field-estimate-days')",
    )
    .run();
  const benId = (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject='ys-test-ben'").get()) as {
    id: string;
  };
  await f.send("POST", "/api/v1/access/grants", {
    subject: { kind: "person", id: benId.id },
    place: { spaceId: "space-core", branchKey: null, fieldKey: null, fieldValue: null },
    profileId: "profile-reader",
  });
  const masked = await f.read("tickets/" + ticket.key, "ys-test-ben");
  expect(masked.statusCode, masked.body).toBe(200);
  expect(masked.json()).not.toHaveProperty("planning");
  expect(masked.json().values).not.toHaveProperty("estimate_days");
  expect((await f.read("tickets/" + ticket.key + "/assignees", "ys-test-ben")).statusCode).toBe(403);
  const cells = await f.read("planning-columns?keys=" + ticket.key, "ys-test-ben");
  expect(cells.statusCode, cells.body).toBe(200);
  expect(cells.body).not.toContain("estimate_days");
  const card = await f.read("tickets/" + ticket.key + "/card", "ys-test-ben");
  expect(card.statusCode, card.body).toBe(200);
  expect(card.json().fields.map((field: { key: string }) => field.key)).not.toContain("estimate_days");
  for (const change of [
    { action: "title", title: "Blocked" },
    { action: "priority", priority: "high" },
    { action: "comment", body: "Blocked" },
  ]) {
    const response = await f.command(
      { ...change, key: ticket.key, version: current.version },
      "work:write",
      "ys-test-ben",
    );
    expect(response.statusCode, response.body).toBe(403);
  }
  expect(
    (
      await f.command(
        { action: "field", key: ticket.key, version: current.version, fieldKey: "estimate_days", value: 4 },
        "work:write",
        "ys-test-ben",
      )
    ).statusCode,
  ).toBe(403);
  expect((await f.get(ticket.key)).values.estimate_days).toBe(2.5);
});
test("inline changes and discussion use the normal ticket, history, validation and version checks", async () => {
  const f = await fixture();
  const item = await f.create("Gantt inline");
  const { key } = item;
  const initial = { key, version: item.version };
  const title = await f.command({ ...initial, action: "title", title: "Updated in Dash" });
  expect(title.statusCode, title.body).toBe(200);
  expect((await f.get(key)).title).toBe("Updated in Dash");
  const stale = await f.command({ ...initial, action: "priority", priority: "high" });
  expect(stale.statusCode, stale.body).toBe(409);
  const next = { key, version: title.json().version };
  expect((await f.command({ ...next, action: "priority", priority: "urgent" })).statusCode).toBe(400);
  expect((await f.command({ ...next, action: "title", title: "    " })).statusCode).toBe(400);
  const priority = await f.command({ ...next, action: "priority", priority: "high" });
  expect(priority.statusCode, priority.body).toBe(200);
  expect((await f.get(key)).priority).toBe("high");
  const comment = { key, version: priority.json().version, action: "comment", body: "Комментарий из Ганта" };
  expect((await f.command(comment, "work:read")).statusCode).toBe(401);
  expect((await f.command({ ...comment, version: 1 })).statusCode).toBe(409);
  expect((await f.command({ ...comment, body: "   " })).statusCode).toBe(400);
  const written = await f.command(comment);
  expect(written.statusCode, written.body).toBe(200);
  const card = await f.read("tickets/" + key + "/card");
  expect(card.statusCode, card.body).toBe(200);
  expect(card.json()).toMatchObject({
    key,
    title: "Updated in Dash",
    priority: "high",
    comments: [{ body: comment.body, id: written.json().id }],
    attachments: [],
    checklist: [],
  });
  const ordinary = await f.admin.request("GET", "/api/v1/tickets/" + key + "/comments");
  expect(ordinary.json().items).toMatchObject([{ body: comment.body, id: written.json().id }]);
  const candidates = await f.read("tickets/" + key + "/assignees");
  expect(candidates.statusCode, candidates.body).toBe(200);
  expect(candidates.json().items.length).toBeGreaterThan(0);
  for (const candidate of candidates.json().items) expect(Object.keys(candidate).sort()).toEqual(["id", "name"]);
  const columns = await f.read("planning-columns?keys=" + key + ",AOS-99999");
  expect(columns.statusCode, columns.body).toBe(200);
  expect(columns.json().items).toHaveLength(1);
  expect(columns.json().items[0].fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "due_date" }),
      expect.objectContaining({ kind: "estimate" }),
    ]),
  );
  expect((await f.read("planning-columns?keys=" + Array(51).fill(key).join(","))).statusCode).toBe(400);
  const history = await f.read("tickets/" + key + "/history");
  expect(history.body).toContain("Updated in Dash");
  expect(history.body).toContain("priority");
});
test("the first-team chooser contains only an eligible PM team and no unrelated edit options", async () => {
  const f = await fixture();
  const pmId = (
    (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject='ys-test-ben'").get()) as { id: string }
  ).id;
  const team = await f.send("POST", "/api/v1/feature-teams", { name: "Roadmap PM", key: "RPM", pmId });
  const other = await f.send("POST", "/api/v1/feature-teams", { name: "Another FT", key: "RFT" });
  await grantManagement(f.admin, pmId, "profile-team-pm", "space-core");
  const ticket = await f.create("First FT");
  const response = await f.read("tickets/" + ticket.key, "ys-test-ben");
  expect(response.statusCode, response.body).toBe(200);
  const { planning } = response.json();
  expect(planning.fields).toEqual([
    expect.objectContaining({ key: "team", editable: true, options: [{ id: team.id, label: team.name }] }),
  ]);
  expect(planning.statuses).toEqual([]);
  const claim = (value: string) =>
    f.command(
      { action: "field", key: ticket.key, version: ticket.version, fieldKey: "team", value },
      "work:write",
      "ys-test-ben",
    );
  expect((await claim(other.id)).statusCode).toBe(403);
  expect((await claim(team.id)).statusCode).toBe(200);
  expect((await f.get(ticket.key)).values.team).toBe(team.id);
});

test("roadmap status uses ordinary DoD and move replaces only the selected branch", async () => {
  const f = await fixture();
  const story = await f.create("Guarded Story", "type-story");
  const before = await f.get(story.key);
  const response = await f.command({
    action: "transition",
    key: story.key,
    version: before.version,
    statusId: "status-story-test",
  });
  expect(response.statusCode, response.body).toBe(422);
  expect((await f.get(story.key)).statusId).toBe(before.statusId);
  const p1 = await f.create("First Epic", "type-epic"),
    p2 = await f.create("Second Epic", "type-epic"),
    p3 = await f.create("Target Epic", "type-epic");
  await f.send("POST", `/api/v1/tickets/${story.key}/parents`, { parentKey: p1.key });
  await f.send("POST", `/api/v1/tickets/${story.key}/parents`, { parentKey: p2.key });
  expect(
    (await f.command({ action: "move", key: story.key, fromParentKey: null, toParentKey: p3.key })).statusCode,
  ).toBe(400);
  const moved = await f.command({ action: "move", key: story.key, fromParentKey: p1.key, toParentKey: p3.key });
  expect(moved.statusCode, moved.body).toBe(200);
  const after = await f.get(story.key);
  expect(after.relations.parents.flatMap((p) => (p.available ? [p.key] : [])).sort()).toEqual([p2.key, p3.key].sort());
  expect(after.spaceId).toBe(story.spaceId);
  const cycle = await f.command({ action: "move", key: p3.key, fromParentKey: null, toParentKey: story.key });
  expect(cycle.statusCode).toBe(422);
  const linked = await f.command({
    action: "create",
    spaceId: "space-production",
    typeId: "type-epic",
    title: "Cross-space linked parent",
    childKey: story.key,
  });
  expect(linked.statusCode, linked.body).toBe(200);
  expect(linked.json().spaceId).toBe("space-production");
  expect((await f.get(story.key)).spaceId).toBe(story.spaceId);
  expect(
    (await f.get(story.key)).relations.parents.flatMap((parent) => (parent.available ? [parent.key] : [])),
  ).toContain(linked.json().key);
  const simpleType = await f.send("POST", "/api/v1/ticket-types", {
    name: "Synthetic unguarded type",
    color: "#556677",
    icon: "flag",
    fieldIds: [],
  });
  const simple = await f.create("Ordinary allowed transition", simpleType.id);
  const options = await f.read("tickets/" + simple.key);
  const target = options
    .json()
    .planning.statuses.find(
      (status: { blocked: boolean; outcomes: string[] }) => !status.blocked && !status.outcomes.length,
    );
  const movedStatus = await f.command({
    action: "transition",
    key: simple.key,
    version: simple.version,
    statusId: target.id,
  });
  expect(movedStatus.statusCode, movedStatus.body).toBe(200);
  expect((await f.get(simple.key)).statusId).toBe(target.id);
});
test("AOS-5230: closing without completion contributes neither a delivery nor a completion date to Dash", async () => {
  const f = await fixture();
  const ticket = await f.create("Cancelled planning work");
  await f.send("POST", "/api/v1/tickets/" + ticket.key + "/cancel", {
    version: ticket.version,
    reason: "Неактуально",
  });
  const q = encodeURIComponent("key = " + ticket.key);
  const response = await f.read("activity-tickets?view=status&q=" + q);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().items).toMatchObject([
    { key: ticket.key, status: { reportIncluded: false, wipIncluded: false } },
  ]);
  const roadmap = await f.read("tickets?q=" + q);
  expect(roadmap.statusCode, roadmap.body).toBe(200);
  expect(roadmap.json().items[0].timeline.observedEnd).toBeNull();
});

test("timeline fact end is latest completion only for currently done noncancelled work", async () => {
  const f = await fixture();
  const ticket = await f.create("Synthetic reopened history");
  const history = historyService(app.db);
  for (const [at, category] of [
    [100, "in_progress"],
    [200, "done"],
    [300, "in_progress"],
    [400, "done"],
  ] as const)
    await history.record(
      ticket.id,
      { id: null, name: null, source: "system" },
      [{ field: "status", from: null, to: { raw: { category }, text: category } }],
      at,
    );
  const timeline = async () => {
    const r = await f.read("tickets?q=" + encodeURIComponent("key = " + ticket.key));
    expect(r.statusCode, r.body).toBe(200);
    return r.json().items[0].timeline;
  };
  await app.db.prepare("UPDATE tickets SET status_id='status-task-done',outcome='done' WHERE id=?").run(ticket.id);
  expect((await timeline()).observedEnd).toBe(new Date(400).toISOString());
  await app.db.prepare("UPDATE tickets SET status_id='status-task-creation',outcome=NULL WHERE id=?").run(ticket.id);
  expect((await timeline()).observedEnd).toBeNull();
  await app.db.prepare("UPDATE tickets SET status_id='status-task-done',outcome='cancelled' WHERE id=?").run(ticket.id);
  expect((await timeline()).observedEnd).toBeNull();
});

test("planning exposes only template labels for enabled types and creates the selected Epic through Task", async () => {
  const f = await fixture();
  const api = "/api/v1/ticket-types/";
  const template = await f.send("POST", api + "type-epic/templates", {
    name: "Release candidate",
    description: "Internal checklist",
    tags: ["rollout"],
    checklist: ["Verify handover"],
    values: {},
    creatorAsCoordinator: true,
  });
  const plan = await f.read("planning-options");
  const epic = plan.json().types.find((t: { id: string }) => t.id === "type-epic");
  expect(epic.templates).toContainEqual({ id: template.id, name: template.name });
  const payload = {
    action: "create",
    spaceId: "space-production",
    typeId: "type-epic",
    templateId: template.id,
    title: "Reviewed release",
  };
  const created = await f.command(payload);
  expect(created.statusCode, created.body).toBe(200);
  const ticket = await f.get(created.json().key);
  expect(ticket).toMatchObject({
    description: template.description,
    checklist: [{ text: "Verify handover" }],
    tags: ["rollout"],
    values: { coordinator: expect.any(String) },
  });
  const mixed = await f.command({ ...payload, typeId: "type-task" });
  expect([400, 422]).toContain(mixed.statusCode);
});
