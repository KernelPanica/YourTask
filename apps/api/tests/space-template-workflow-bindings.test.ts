import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { StatusScheme, WorkflowStatusBindings } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function send(method: string, url: string, body?: unknown, code = 200) {
  const response = await admin.request(method, url, body, await csrf(admin));
  expect(response.statusCode, response.body).toBe(code);
  return response.json();
}
const schemePath = "/api/v1/ticket-types/type-task/scheme";
async function scheme(spaceId?: string): Promise<StatusScheme> {
  return send("GET", schemePath + (spaceId ? "?spaceId=" + spaceId : ""));
}
async function setRoles(spaceId: string | null, roles: WorkflowStatusBindings) {
  const target = (await app.db
    .prepare(
      "SELECT id FROM status_schemes WHERE type_id='type-task' AND (space_id=? OR (CAST(? AS TEXT) IS NULL AND space_id IS NULL))",
    )
    .get(spaceId, spaceId)) as { id: string };
  await app.db
    .prepare(
      "INSERT INTO workflow_scheme_bindings(scheme_id,roles_json,revision) VALUES(?,?,1) ON CONFLICT(scheme_id) DO UPDATE SET roles_json=excluded.roles_json,revision=workflow_scheme_bindings.revision+1",
    )
    .run(target.id, JSON.stringify(roles));
}
async function roles(spaceId: string) {
  const row = (await app.db
    .prepare(
      "SELECT b.roles_json FROM workflow_scheme_bindings b JOIN status_schemes s ON s.id=b.scheme_id WHERE s.type_id='type-task' AND s.space_id=?",
    )
    .get(spaceId)) as { roles_json: string };
  return JSON.parse(row.roles_json) as WorkflowStatusBindings;
}
async function capture() {
  return send("POST", "/api/v1/spaces/space-production/templates", { name: "Workflow snapshot" }, 201);
}
async function instantiate(id: string, requestId = "copy") {
  return send(
    "POST",
    `/api/v1/space-templates/${id}/instantiate`,
    { name: "Independent workflow " + requestId, requestId },
    201,
  );
}
type Captured = { schemes: (StatusScheme & { workflowBindings?: Partial<WorkflowStatusBindings> })[] };
async function rewrite(id: string, edit: (snapshot: Captured) => void) {
  const row = (await app.db.prepare("SELECT config FROM space_templates WHERE id=?").get(id)) as { config: string };
  const snapshot = JSON.parse(row.config) as Captured;
  edit(snapshot);
  await app.db.prepare("UPDATE space_templates SET config=? WHERE id=?").run(JSON.stringify(snapshot), id);
}
async function globalState() {
  return {
    schemes: await app.db.prepare("SELECT * FROM status_schemes WHERE space_id IS NULL ORDER BY id").all(),
    statuses: await app.db
      .prepare(
        "SELECT st.* FROM scheme_statuses st JOIN status_schemes sc ON sc.id=st.scheme_id WHERE sc.space_id IS NULL ORDER BY st.id",
      )
      .all(),
    profiles: await app.db.prepare("SELECT * FROM access_profiles ORDER BY id").all(),
    roles: await app.db
      .prepare(
        "SELECT b.* FROM workflow_scheme_bindings b JOIN status_schemes s ON s.id=b.scheme_id WHERE s.space_id IS NULL ORDER BY b.scheme_id",
      )
      .all(),
    types: await app.db.prepare("SELECT * FROM workflow_type_bindings ORDER BY type_id").all(),
    grants: await app.db.prepare("SELECT * FROM access_grants ORDER BY id").all(),
  };
}

test("copied override roles use captured source IDs, not matching names, current source or global assignments", async () => {
  const base = await scheme();
  const source = (await send("PUT", schemePath, {
    spaceId: "space-production",
    strictOrder: base.strictOrder,
    statuses: [...base.statuses].reverse(),
  })) as StatusScheme;
  await setRoles("space-production", { review: source.statuses[2]!.id, queue: source.statuses[0]!.id, rework: null });
  const saved = await capture();
  await setRoles("space-production", { review: null, queue: null, rework: source.statuses[1]!.id });
  await send("DELETE", schemePath + "?spaceId=space-production");
  await setRoles(null, { review: base.statuses[0]!.id, queue: base.statuses[1]!.id, rework: base.statuses[2]!.id });
  const before = await globalState();
  const copy = await instantiate(saved.id),
    copied = await scheme(copy.id);
  expect(await roles(copy.id)).toEqual({ review: copied.statuses[2]!.id, queue: copied.statuses[0]!.id, rework: null });
  expect(copied.statuses.some((status) => source.statuses.some((old) => old.id === status.id))).toBe(false);
  expect(await globalState()).toEqual(before);
  expect((await instantiate(saved.id)).id).toBe(copy.id);
});

test("capturing an inherited workflow records effective roles and preserves explicit null after global changes", async () => {
  const base = await scheme();
  await setRoles(null, { review: base.statuses[1]!.id, queue: null, rework: base.statuses[3]!.id });
  const saved = await capture();
  await setRoles(null, { review: null, queue: base.statuses[0]!.id, rework: null });
  const copy = await instantiate(saved.id),
    copied = await scheme(copy.id);
  expect(await roles(copy.id)).toEqual({ review: copied.statuses[1]!.id, queue: null, rework: copied.statuses[3]!.id });
});

test("legacy snapshots copy workflows without silently assigning current global business roles", async () => {
  const saved = await capture();
  await rewrite(saved.id, (snapshot) => {
    for (const scheme of snapshot.schemes) delete scheme.workflowBindings;
  });
  const base = await scheme();
  await setRoles(null, { review: base.statuses[0]!.id, queue: base.statuses[1]!.id, rework: base.statuses[2]!.id });
  const before = await globalState(),
    copy = await instantiate(saved.id);
  expect(await roles(copy.id)).toEqual({ review: null, queue: null, rework: null });
  expect((await scheme(copy.id)).statuses).toHaveLength(base.statuses.length);
  expect(await globalState()).toEqual(before);
});

test("template recapture updates its workflow bindings while existing instances remain independent", async () => {
  const base = await scheme();
  await setRoles(null, { review: base.statuses[1]!.id, queue: null, rework: null });
  const saved = await capture(),
    first = await instantiate(saved.id);
  await setRoles(null, { review: null, queue: base.statuses[2]!.id, rework: null });
  await send("PATCH", `/api/v1/space-templates/${saved.id}`, {
    version: saved.version,
    sourceSpaceId: "space-production",
  });
  const second = await instantiate(saved.id, "recaptured"),
    copied = await scheme(second.id);
  expect(await roles(second.id)).toEqual({ review: null, queue: copied.statuses[2]!.id, rework: null });
  expect((await roles(first.id)).review).not.toBeNull();
  expect((await roles(first.id)).queue).toBeNull();
});

test.each(["foreign", "missing-role", "duplicate-id"])(
  "invalid captured role authority is rejected atomically: %s",
  async (kind) => {
    const saved = await capture();
    await rewrite(saved.id, (snapshot) => {
      const scheme = snapshot.schemes.find((s: StatusScheme) => s.typeId === "type-task")!;
      if (kind === "foreign")
        scheme.workflowBindings!.review = snapshot.schemes.find(
          (s: StatusScheme) => s.typeId !== "type-task",
        )!.statuses[0]!.id;
      if (kind === "missing-role") delete scheme.workflowBindings!.queue;
      if (kind === "duplicate-id") scheme.statuses[1]!.id = scheme.statuses[0]!.id;
    });
    const before = await app.db.prepare("SELECT COUNT(*) AS n FROM spaces").get();
    await send(
      "POST",
      `/api/v1/space-templates/${saved.id}/instantiate`,
      { name: "Rejected", requestId: "rejected" },
      400,
    );
    expect(await app.db.prepare("SELECT COUNT(*) AS n FROM spaces").get()).toEqual(before);
  },
);
