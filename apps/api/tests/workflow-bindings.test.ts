import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import type { WorkflowBindingsView, Ticket, StatusScheme } from "@yourtask/contracts";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => {
  await app?.close();
});
const endpoint = "/api/v1/ticket-types/type-story/workflow-bindings";
const read = async () => {
  const r = await admin.request("GET", endpoint);
  expect(r.statusCode, r.body).toBe(200);
  return r.json<WorkflowBindingsView>();
};
test("administrator bindings use version checks and reject foreign status and option IDs", async () => {
  const old = await read();
  expect(old.type.feature).toBe(true);
  expect(old.statuses.review).toBeTruthy();
  const bad = await admin.request(
    "PUT",
    endpoint,
    { ...old, statuses: { ...old.statuses, review: "status-bug-test" } },
    await csrf(admin),
  );
  expect(bad.statusCode, bad.body).toBe(400);
  const result = await admin.request("PUT", endpoint, old, await csrf(admin));
  expect(result.statusCode, result.body).toBe(200);
  const stale = await admin.request("PUT", endpoint, old, await csrf(admin));
  expect(stale.statusCode, stale.body).toBe(409);
});
test("renaming a review status preserves semantic role and optional review is bound to the selected option", async () => {
  const config = await read();
  await app.db
    .prepare("UPDATE scheme_statuses SET name=? WHERE id=?")
    .run("Проверено независимо от языка", config.statuses.review);
  const same = await read();
  expect(same.statuses.review).toBe(config.statuses.review);
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    { title: "Bindings fixture", typeId: "type-story", spaceId: "space-production" },
    await csrf(admin),
  );
  expect(created.statusCode, created.body).toBe(201);
  const t = created.json<Ticket>();
  const saved = await admin.request(
    "PATCH",
    `/api/v1/tickets/${t.key}`,
    { version: t.version, values: { test_required: config.type.review!.skippedOptionId } },
    await csrf(admin),
  );
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().workflowReview).toEqual({ required: false, skipped: true });
});
test("custom scheme remaps explicit source IDs and deletion leaves an unassigned role", async () => {
  const old = await read();
  const r = await admin.request("GET", "/api/v1/ticket-types/type-story/scheme");
  expect(r.statusCode, r.body).toBe(200);
  const scheme = r.json<StatusScheme>();
  const own = await admin.request(
    "PUT",
    "/api/v1/ticket-types/type-story/scheme",
    { ...scheme, spaceId: "space-production" },
    await csrf(admin),
  );
  expect(own.statusCode, own.body).toBe(200);
  const scoped = await admin.request("GET", endpoint + "?spaceId=space-production");
  const bindings = scoped.json<WorkflowBindingsView>();
  expect(bindings.statuses.review).not.toBe(old.statuses.review);
  expect(bindings.statuses.review).toBeTruthy();
  const custom = own.json<StatusScheme>();
  const removed = await admin.request(
    "PUT",
    "/api/v1/ticket-types/type-story/scheme",
    { ...custom, statuses: custom.statuses.filter((s) => s.id !== bindings.statuses.review) },
    await csrf(admin),
  );
  expect(removed.statusCode, removed.body).toBe(200);
  expect((await admin.request("GET", endpoint + "?spaceId=space-production")).json().statuses.review).toBeNull();
});

test("removing review binding cannot waive an explicit tester requirement", async () => {
  const old = await read();
  const type = async () => (await admin.request("GET", "/api/v1/ticket-types/type-story")).json();
  expect((await type()).reviewFieldId).toBe(old.type.review!.fieldId);
  old.type.review = null;
  const saved = await admin.request("PUT", endpoint, old, await csrf(admin));
  expect(saved.statusCode, saved.body).toBe(200);
  expect(await type()).not.toHaveProperty("reviewFieldId");
  const { workflowReview } = await import("../src/tickets/workflow-bindings.js");
  const { missingRequirements } = await import("@yourtask/contracts");
  const review = await workflowReview(app.db, { typeId: "type-story", values: {} });
  expect(review).toEqual({ required: true, skipped: false });
  expect(
    missingRequirements(
      { requirements: [{ kind: "tester_if_required" }] },
      {
        values: {},
        description: "",
        checklist: [],
        people: { assignees: [], customer: null, tester: null },
        workflowReview: review,
      },
    ),
  ).toHaveLength(1);
});
test("a retired review choice cannot keep waiving checks on an older feature", async () => {
  const { workflowReview } = await import("../src/tickets/workflow-bindings.js");
  const old = await read();
  const review = old.type.review!;
  const subject = { typeId: "type-story", values: { test_required: review.skippedOptionId } };
  expect(await workflowReview(app.db, subject)).toEqual({ required: false, skipped: true });
  await app.db.prepare("DELETE FROM ticket_field_options WHERE id=?").run(review.skippedOptionId);
  expect(await workflowReview(app.db, subject)).toEqual({ required: true, skipped: false });
  expect((await read()).problems.length).toBeGreaterThan(0);
});
test("the legacy importer leaves incomplete or foreign option sets unbound", async () => {
  const { upgradeWorkflowBindings } = await import("../src/tickets/workflow-bindings-upgrade.js");
  const { workflowTypeBindings } = await import("../src/tickets/workflow-bindings.js");
  const db = app.db;
  await db.prepare("DELETE FROM task_data_upgrades WHERE id=?").run("workflow-bindings-v1");
  await db.prepare("DELETE FROM workflow_type_bindings").run();
  await db
    .prepare("UPDATE ticket_field_options SET field_id=?, position=97 WHERE id=?")
    .run("field-severity", "field-test-required-no");
  await db.prepare("DELETE FROM ticket_field_options WHERE id=?").run("field-bug-decision-later");
  await upgradeWorkflowBindings(db);
  expect((await workflowTypeBindings(db, "type-story")).config.review).toBeNull();
  expect((await workflowTypeBindings(db, "type-bug")).config.decision).toBeNull();
});
test("owner fallback none preserves an empty owner even when a customer is present", async () => {
  const old = await read();
  old.type.owner.sources = ["none"];
  const saved = await admin.request("PUT", endpoint, old, await csrf(admin));
  expect(saved.statusCode, saved.body).toBe(200);
  const me = (await admin.request("GET", "/api/v1/me")).json().user.id;
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    { title: "No owner fallback", typeId: "type-story", spaceId: "space-production" },
    await csrf(admin),
  );
  expect(created.statusCode, created.body).toBe(201);
  const t = created.json<Ticket>();
  const patched = await admin.request(
    "PATCH",
    `/api/v1/tickets/${t.key}`,
    { version: t.version, people: { customerId: me } },
    await csrf(admin),
  );
  expect(patched.statusCode, patched.body).toBe(200);
  expect(patched.json().people.owner).toBeNull();
});

test.each(["guild", "feature_team"] as const)(
  "owner SQL equals card for %s scalar, array, ambiguous owners and detached fields",
  async (kind) => {
    const config = await read();
    config.type.owner = { sources: ["team_lead", "customer"], teamKind: kind, ambiguity: "first" };
    const me = (await admin.request("GET", "/api/v1/me")).json().user.id;
    const other = (await (await signIn(app, { login: "anna" })).user.request("GET", "/api/v1/me")).json().user.id;
    const team = kind === "feature_team",
      table = team ? "feature_teams" : "guilds",
      column = team ? "pm_id" : "lead_id";
    for (const [id, person] of [
      ["binding-a", me],
      ["binding-z", other],
    ])
      await app.db
        .prepare(`INSERT INTO ${table}(id,name,${column},created_at,updated_at) VALUES(?,?,?,1,1)`)
        .run(id, id, person);
    const saved = await admin.request("PUT", endpoint, config, await csrf(admin));
    expect(saved.statusCode, saved.body).toBe(200);
    const created = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Owner parity", typeId: "type-story", spaceId: "space-production" },
      await csrf(admin),
    );
    const t = created.json<Ticket>();
    const key = team ? "team" : "stream",
      fieldId = team ? config.type.teamFieldId : config.type.streamsFieldId;
    async function parity(expected: string | null) {
      const card = (await admin.request("GET", `/api/v1/tickets/${t.key}`)).json<Ticket>();
      expect(card.people.owner?.id ?? null).toBe(expected);
      const search = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent("owner = me()"));
      expect(search.statusCode, search.body).toBe(200);
      expect(search.json().items.some((item: Ticket) => item.key === t.key)).toBe(expected === me);
    }
    await app.db
      .prepare("UPDATE tickets SET field_values=? WHERE id=?")
      .run(JSON.stringify({ [key]: "binding-a" }), t.id);
    await parity(me);
    await app.db
      .prepare("UPDATE tickets SET field_values=? WHERE id=?")
      .run(JSON.stringify({ [key]: ["binding-z", "binding-a", "binding-a"] }), t.id);
    await parity(me);
    const next = await read();
    next.type.owner.ambiguity = "empty";
    const changed = await admin.request("PUT", endpoint, next, await csrf(admin));
    expect(changed.statusCode, changed.body).toBe(200);
    await parity(null);
    await app.db
      .prepare("UPDATE tickets SET field_values=? WHERE id=?")
      .run(JSON.stringify({ [key]: ["binding-a"] }), t.id);
    await parity(me);
    await app.db.prepare("DELETE FROM ticket_type_fields WHERE type_id=? AND field_id=?").run(t.typeId, fieldId);
    await parity(null);
  },
);
test("invalid dimensional sources, malformed options and none mixed with fallback are rejected", async () => {
  for (const mutate of [
    (c: WorkflowBindingsView) => {
      c.type.teamFieldId = c.type.streamsFieldId;
    },
    (c: WorkflowBindingsView) => {
      c.type.owner.sources = ["none", "customer"];
    },
    (c: WorkflowBindingsView) => {
      c.type.severity = { fieldId: "field-severity", blockingOptionIds: "invalid" as unknown as string[] };
    },
  ]) {
    const config = await read();
    mutate(config);
    const response = await admin.request("PUT", endpoint, config, await csrf(admin));
    expect(response.statusCode, response.body).toBe(400);
  }
});

test("new decision option IDs are searchable only while the configured field remains attached", async () => {
  const url = "/api/v1/ticket-types/type-bug/workflow-bindings";
  const config = (await admin.request("GET", url)).json<WorkflowBindingsView>();
  const binding = config.type.decision!;
  for (const [role, id] of Object.entries({
    before_acceptance: "custom-before",
    later: "custom-later",
    wont_fix: "custom-wont",
  })) {
    await app.db
      .prepare("INSERT INTO ticket_field_options(id,field_id,label,position) VALUES(?,?,?,10)")
      .run(id, binding.fieldId, id);
    binding.options[role as keyof typeof binding.options] = id;
  }
  const saved = await admin.request("PUT", url, config, await csrf(admin));
  expect(saved.statusCode, saved.body).toBe(200);
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    { title: "New decision options", typeId: "type-bug", spaceId: "space-production" },
    await csrf(admin),
  );
  const t = created.json<Ticket>();
  await app.db
    .prepare("UPDATE tickets SET field_values=? WHERE id=?")
    .run(JSON.stringify({ bug_decision: "custom-later" }), t.id);
  const matches = async () => {
    const r = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent("bugDecision = later"));
    expect(r.statusCode, r.body).toBe(200);
    return r.json().items.some((item: Ticket) => item.key === t.key);
  };
  expect(await matches()).toBe(true);
  await app.db.prepare("DELETE FROM ticket_type_fields WHERE type_id=? AND field_id=?").run(t.typeId, binding.fieldId);
  expect(await matches()).toBe(false);
});
