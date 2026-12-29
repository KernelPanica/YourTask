import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, test, expect } from "vitest";
import type { Ticket, ReleaseComposition } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { makeReader } from "./scenario-rights.js";
import { grantManagement } from "./role-fixtures.js";
let app: FastifyInstance, admin: Client, path: string, typeId: string;
const spaceId = "space-production";
const post = async (path: string, data: object, user = admin) => user.request("POST", path, data, await csrf(user));
async function create(title: string, type = "epic", extra: object = {}) {
  const res = await post("/api/v1/tickets", { title, spaceId, typeId: "type-" + type, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Ticket;
}
const addLinks = (epicKey: string, keys: string[], action = "add", actor = admin) =>
  post("/api/v1/tickets/bulk-epic-links", { keys, action, epicKey, typeId }, actor);
async function stage(ticket: Ticket) {
  const res = await post(path + "/stages", { kind: "release", ticketKey: ticket.key, name: ticket.title });
  expect(res.statusCode, res.body).toBe(201);
  return path + "/stages/" + res.json().id + "/release";
}
async function inspect(target: string, previous?: string, user = admin) {
  const res = await user.request(
    "GET",
    target + "?planTypeId=" + typeId + (previous ? "&previousStageId=" + previous : ""),
  );
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as ReleaseComposition;
}
function body(result: ReleaseComposition, exclude: string[] = []) {
  return {
    planTypeId: typeId,
    excludedKeys: exclude,
    statusId: "status-epic-done",
    outcome: "done",
    eventId: result.stage.id,
    snapshot: result.snapshot,
    ...(result.previousStageId ? { previousStageId: result.previousStageId } : {}),
  };
}
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  const p = await post("/api/v1/tracked-products", {
    name: "Demo",
    metric: "Progress",
    unit: "%",
    target: "100",
    spaceId,
  });
  expect(p.statusCode, p.body).toBe(201);
  path = "/api/v1/tracked-products/" + p.json().id;
  const tp = await post("/api/v1/link-types", {
    name: "Планируется в билд",
    inverseName: "Включает в билд",
    symmetric: false,
  });
  expect(tp.statusCode, tp.body).toBe(201);
  typeId = tp.json().id;
});
afterEach(async () => app?.close());
test("100 inherited cards plus five new and two revised save exactly seven deltas, no reparenting, immutable on unlink", async () => {
  const pm = (await signIn(app, { login: "anna" })).user;
  const pmId = (await pm.request("GET", "/api/v1/me")).json().user.id;
  await grantManagement(admin, pmId, "profile-team-pm", spaceId);
  const ft = await post("/api/v1/feature-teams", { name: "Release team", key: "Release", pmId });
  expect(ft.statusCode, ft.body).toBe(201);
  const values = { team: ft.json().id };
  const parent = await create("World exploration"),
    first = await create("First"),
    second = await create("Second"),
    third = await create("Third");
  const map = await create("World map", "story", { parentKey: parent.key });
  for (const card of [second, map]) {
    const assigned = await admin.request(
      "PATCH",
      "/api/v1/tickets/" + card.key,
      { version: card.version, values },
      await csrf(admin),
    );
    expect(assigned.statusCode, assigned.body).toBe(200);
  }
  await insertLoadTickets(app.db, spaceId, 104, (i) => ({
    statusId: "status-story-backlog",
    title: "Synthetic " + i,
    fields: values,
  }));
  const keys = [
    map.key,
    ...(
      (await app.db.prepare("SELECT key FROM tickets WHERE title LIKE 'Synthetic %' ORDER BY number").all()) as {
        key: string;
      }[]
    ).map((r) => r.key),
  ];
  const added = await addLinks(first.key, keys.slice(0, 100));
  expect(added.statusCode, added.body).toBe(200);
  expect(added.json().changed.length).toBe(100);
  expect((await addLinks(first.key, keys.slice(0, 100))).json().unchanged).toBe(100);
  expect((await admin.request("GET", "/api/v1/tickets/" + first.key)).json().statusId).toBe(first.statusId);
  const a = await stage(first),
    b = await stage(second),
    c = await stage(third);
  const v1 = await inspect(a);
  expect(v1.cards.length).toBe(100);
  const sent = await post(a, body(v1));
  expect(sent.statusCode, sent.body).toBe(200);
  expect((await post(a, body(v1))).json()).toMatchObject({ repeated: true, entryId: sent.json().entryId });
  expect((await post(a, body(v1, [map.key]))).statusCode).toBe(409);
  const delta = [...keys.slice(100), ...keys.slice(0, 2)];
  const outside = await create("Different scope", "story");
  expect((await addLinks(second.key, [...delta, outside.key], "add", pm)).statusCode).toBe(403);
  const planned = await addLinks(second.key, delta, "add", pm);
  expect(planned.statusCode, planned.body).toBe(200);
  expect(planned.json().changed).toHaveLength(7);
  const v2 = await inspect(b, v1.stage.id, pm);
  expect(v2.cards).toHaveLength(105);
  expect(v2.cards.filter((r) => r.action === "include")).toHaveLength(5);
  expect(v2.cards.filter((r) => r.action === "update")).toHaveLength(2);
  const confirmed = await post(b, body(v2), pm);
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  expect(
    await app.db.prepare("SELECT ticket_id FROM product_release_changes WHERE stage_id=?").all(v2.stage.id),
  ).toHaveLength(7);
  expect((await addLinks(second.key, delta, "remove")).statusCode).toBe(200);
  expect((await inspect(b)).cards).toEqual(v2.cards);
  const v3 = await inspect(c, v2.stage.id);
  expect(v3.cards.filter((r) => r.action === "carry")).toHaveLength(105);
  expect((await post(c, body(v3, [map.key]))).statusCode).toBe(200);
  expect((await inspect(c)).cards.filter((x) => x.action === "exclude").map((c) => c.key)).toEqual([map.key]);
  const fresh = (await admin.request("GET", "/api/v1/tickets/" + map.key)).json() as Ticket;
  expect(fresh.relations.parents.map((p) => ("key" in p ? p.key : null))).toContain(parent.key);
  expect((await admin.request("GET", path)).json().entries.map((r: { kind: string }) => r.kind)).toEqual([
    "release",
    "release",
    "release",
  ]);
}, 60000);
test("linked changes after preview or a denied QA check leave the Epic and the journal unchanged", async () => {
  const rule = await post("/api/v1/ticket-types/type-epic/transition-rules", {
    name: "Quality",
    tagsAll: ["controlled"],
    fieldsEqual: {},
    statusIds: ["status-epic-done"],
    requirements: [{ kind: "checklist_done" }, { kind: "checklist_present" }],
  });
  expect(rule.statusCode, rule.body).toBe(200);
  const template = await post("/api/v1/ticket-types/type-epic/templates", {
    name: "Controlled",
    tags: ["controlled"],
    description: "QA required",
    values: {},
  });
  expect(template.statusCode, template.body).toBe(201);
  const epic = await create("Candidate", "epic", { templateId: template.json().id });
  expect(epic.tags).toContain("controlled");
  const feature = await create("Option", "story");
  const a = await stage(epic);
  const preview = await inspect(a);
  expect((await addLinks(epic.key, [feature.key])).statusCode).toBe(200);
  expect((await post(a, body(preview))).statusCode).toBe(409);
  const current = await inspect(a);
  const denied = await post(a, body(current));
  expect(denied.statusCode, denied.body).toBe(422);
  expect((await admin.request("GET", path)).json().entries).toEqual([]);
  expect((await admin.request("GET", "/api/v1/tickets/" + epic.key)).json().statusId).toBe(epic.statusId);
  expect(await app.db.prepare("SELECT * FROM product_releases").all()).toHaveLength(0);
});
test("hidden cards do not enter a reader's release, and link batches check every ticket before any writes", async () => {
  const user = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, user);
  const epic = await create("Candidate"),
    feature = await create("Restricted", "story");
  const a = await stage(epic);
  expect((await addLinks(epic.key, [feature.key, "AOS-999999"])).statusCode).toBe(404);
  expect((await addLinks(epic.key, [feature.key], "add", user)).statusCode).toBe(403);
  expect((await inspect(a)).cards).toHaveLength(0);
  expect((await addLinks(epic.key, [feature.key])).statusCode).toBe(200);
  const res = await admin.request(
    "PUT",
    "/api/v1/tickets/" + feature.key + "/visibility",
    { visibility: "hidden", version: feature.version },
    await csrf(admin),
  );
  expect(res.statusCode, res.body).toBe(200);
  const reader = await inspect(a, undefined, user);
  expect(reader.cards).toEqual([]);
  expect(reader.snapshot).toBeNull();
  const data = body(await inspect(a));
  expect((await post(a, data, user)).statusCode).toBe(403);
  const sent = await Promise.all([post(a, data), post(a, data)]);
  expect(sent.map((r) => r.json().repeated).sort()).toEqual([false, true]);
  expect((await inspect(a, undefined, user)).cards).toEqual([]);
  expect((await admin.request("GET", path)).json().entries.length).toBe(1);
});
