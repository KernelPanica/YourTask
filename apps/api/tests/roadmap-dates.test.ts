import type { WorkloadCapacityConfig } from "../src/integrations/workload-capacity.js";
import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test } from "vitest";
import { ROADMAP_SCHEDULE_LIMIT } from "../src/integrations/roadmap-dates.js";
import type { Ticket, LinkType } from "@yourtask/contracts";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { grantScenarioRights } from "./scenario-rights.js";

const pair = generateKeyPairSync("ed25519");
const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
function assertion(subject = "ys-test-admin", scope = "work:write") {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000),
    body =
      encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" }) +
      "." +
      encode({
        iss: "yourdash",
        aud: scope === "work:read" ? "urn:yourtask:yourdash:work" : "urn:yourtask:yourdash:work-write",
        scope,
        sub: subject,
        iat: now,
        exp: now + 45,
      });
  return "Bearer " + body + "." + sign(null, Buffer.from(body), pair.privateKey).toString("base64url");
}
async function fixture(workloadCapacity?: WorkloadCapacityConfig) {
  const app = await createTestApp({
    yourDashDelegationPublicKey: publicKey,
    ...(workloadCapacity ? { workloadCapacity } : {}),
  });
  await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
  const admin = (await signIn(app, { login: "admin" })).user,
    ben = (await signIn(app, { login: "ben" })).user;
  const send = async (method: string, url: string, body: unknown) =>
    admin.request(method, url, body, await csrf(admin));
  const types = (await admin.request("GET", "/api/v1/link-types")).json<{ items: LinkType[] }>().items;
  const block = types.find((type) => type.key === "blocks")!.id;
  async function create(title: string, startDate: string, endDate: string) {
    const response = await send("POST", "/api/v1/tickets", { spaceId: "space-core", typeId: "type-task", title });
    expect(response.statusCode, response.body).toBe(201);
    const ticket = response.json<Ticket>();
    const dated = await send("PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, startDate, endDate });
    expect(dated.statusCode, dated.body).toBe(200);
    return dated.json<Ticket>();
  }
  const a = await create("Source", "2026-12-01", "2026-12-03"),
    b = await create("Dependent", "2026-12-04", "2026-12-06"),
    c = await create("Tail", "2026-12-07", "2026-12-08");
  for (const [from, to] of [
    [a, b],
    [b, c],
  ] as const)
    expect(
      (await send("POST", `/api/v1/tickets/${from.key}/links`, { typeId: block, targetKey: to.key })).statusCode,
    ).toBe(200);
  const get = async (key: string) => (await admin.request("GET", `/api/v1/tickets/${key}`)).json<Ticket>();
  const current = await get(a.key);
  const input = {
    key: a.key,
    version: current.version,
    startDate: "2026-12-01",
    endDate: "2026-12-05",
    autoShift: true,
  };
  const command = (payload: Record<string, unknown>, subject?: string) =>
    app.inject({
      method: "POST",
      url: "/api/v1/integrations/yourdash/commands",
      headers: { authorization: assertion(subject) },
      payload,
    });
  const dates = async () =>
    Promise.all(
      [a, b, c].map(async (ticket) => {
        const current = await get(ticket.key);
        return { key: current.key, startDate: current.startDate, endDate: current.endDate, version: current.version };
      }),
    );
  return { app, admin, ben, a, b, c, get, send, input, command, dates };
}

test("server preview rolls back, chain apply is atomic/idempotent and entire actor-scoped undo restores dates", async () => {
  const f = await fixture();
  try {
    const before = await f.dates(),
      history = await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().changes.map((item: { after: { startDate: string; endDate: string } }) => item.after)).toEqual(
      [
        { startDate: "2026-12-01", endDate: "2026-12-05" },
        { startDate: "2026-12-06", endDate: "2026-12-08" },
        { startDate: "2026-12-09", endDate: "2026-12-10" },
      ],
    );
    expect(await f.dates()).toEqual(before);
    expect(await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(history);
    expect(((await f.app.db.prepare("SELECT count(*) AS n FROM ticket_operations").get()) as { n: number }).n).toBe(0);
    const payload = {
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "shift-one",
    };
    const applied = await f.command(payload);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().undoAvailable).toBe(true);
    const after = await f.dates(),
      journal = await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
    expect((await f.command(payload)).statusCode).toBe(200);
    expect(await f.dates()).toEqual(after);
    expect(await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(journal);
    expect((await f.command({ action: "dates-undo", operationId: "shift-one" }, "ys-test-ben")).statusCode).toBe(404);
    const undone = await f.command({ action: "dates-undo", operationId: "shift-one" });
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await f.dates()).map(({ version, ...dates }) => dates)).toEqual(
      before.map(({ version, ...dates }) => dates),
    );
    const undoVersions = await f.dates();
    expect((await f.command({ action: "dates-undo", operationId: "shift-one" })).statusCode).toBe(200);
    expect(await f.dates()).toEqual(undoVersions);
  } finally {
    await f.app.close();
  }
});

test("stale preview and unsafe undo never partially update a chain; dates-only mode leaves dependents alone", async () => {
  const f = await fixture();
  try {
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    const b = await f.get(f.b.key);
    expect(
      (await f.send("PATCH", `/api/v1/tickets/${b.key}`, { version: b.version, endDate: "2026-12-07" })).statusCode,
    ).toBe(200);
    const stale = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "stale",
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect((await f.get(f.a.key)).endDate).toBe("2026-12-03");
    const alone = { ...f.input, autoShift: false },
      single = await f.command({ action: "dates-preview", input: alone });
    expect(single.json().changes).toHaveLength(1);
    const applied = await f.command({
      action: "dates-apply",
      input: alone,
      previewId: single.json().previewId,
      requestId: "alone",
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await f.get(f.b.key)).startDate).toBe("2026-12-04");
    const a = await f.get(f.a.key);
    await f.send("PATCH", `/api/v1/tickets/${a.key}`, { version: a.version, endDate: "2026-12-06" });
    const before = await f.dates();
    expect((await f.command({ action: "dates-undo", operationId: "alone" })).statusCode).toBe(409);
    expect(await f.dates()).toEqual(before);
    const source = await f.get(f.a.key),
      batchInput = { ...f.input, version: source.version, endDate: "2026-12-09" };
    const batchPreview = await f.command({ action: "dates-preview", input: batchInput });
    expect(batchPreview.statusCode, batchPreview.body).toBe(200);
    expect(
      (
        await f.command({
          action: "dates-apply",
          input: batchInput,
          previewId: batchPreview.json().previewId,
          requestId: "batch-two",
        })
      ).statusCode,
    ).toBe(200);
    const tail = await f.get(f.c.key);
    expect(
      (await f.send("PATCH", `/api/v1/tickets/${tail.key}`, { version: tail.version, endDate: "2026-12-20" }))
        .statusCode,
    ).toBe(200);
    const changedChain = await f.dates();
    expect((await f.command({ action: "dates-undo", operationId: "batch-two" })).statusCode).toBe(409);
    expect(await f.dates()).toEqual(changedChain);
  } finally {
    await f.app.close();
  }
});

test("autoshift fails closed for missing dates or missing batch rights and never reveals a hidden dependent", async () => {
  const f = await fixture();
  try {
    await grantScenarioRights(f.admin, f.ben, "space-core", { view: ["all"], dates: ["all"] });
    const denied = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(denied.statusCode, denied.body).toBe(403);
    const profile = (await f.admin.request("GET", "/api/v1/access/profiles"))
      .json()
      .items.find((profile: { key: string }) => profile.key === "scenario_rights");
    expect(
      (
        await f.send("PATCH", "/api/v1/access/profiles/" + profile.id, {
          rights: { view: ["all"], dates: ["all"], bulk: ["all"] },
        })
      ).statusCode,
    ).toBe(200);
    const hidden = await f.get(f.c.key);
    const visibility = await f.send("PUT", `/api/v1/tickets/${hidden.key}/visibility`, {
      version: hidden.version,
      visibility: "hidden",
      allow: [],
    });
    expect(visibility.statusCode, visibility.body).toBe(200);
    const before = await f.dates(),
      response = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(response.statusCode, response.body).toBe(403);
    expect(response.body).not.toContain(hidden.key);
    expect(response.body).not.toContain(hidden.title);
    expect(await f.dates()).toEqual(before);
    const b = await f.get(f.b.key);
    await f.send("PATCH", `/api/v1/tickets/${b.key}`, { version: b.version, endDate: null });
    const missing = await f.command({ action: "dates-preview", input: f.input });
    expect(missing.statusCode, missing.body).toBe(422);
  } finally {
    await f.app.close();
  }
});

test("oversized schedules and preexisting dependency cycles are rejected before writes", async () => {
  const f = await fixture();
  try {
    const db = f.app.db;
    await insertLoadTickets(db, "space-core", ROADMAP_SCHEDULE_LIMIT + 1, () => ({
      statusId: f.a.statusId,
      title: "Bounded schedule fixture",
      fields: {},
    }));
    const rows = (await db.prepare("SELECT id FROM tickets WHERE title='Bounded schedule fixture'").all()) as {
      id: string;
    }[];
    const type = (await db.prepare("SELECT id FROM link_types WHERE key='blocks' AND is_test=0").get()) as {
      id: string;
    };
    for (const row of rows)
      await db
        .prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES(?,?,?,?,NULL,0)")
        .run("bounded-" + row.id, type.id, f.a.id, row.id);
    const before = await f.dates(),
      tooMany = await f.command({ action: "dates-preview", input: f.input });
    expect(tooMany.statusCode, tooMany.body).toBe(422);
    expect(tooMany.json().detail).toContain(String(ROADMAP_SCHEDULE_LIMIT));
    expect(await f.dates()).toEqual(before);
    await db.prepare("DELETE FROM ticket_links WHERE id LIKE 'bounded-%'").run();
    await db
      .prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES(?,?,?,?,NULL,0)")
      .run("legacy-cycle", type.id, f.c.id, f.a.id);
    const cycle = await f.command({ action: "dates-preview", input: f.input });
    expect(cycle.statusCode, cycle.body).toBe(422);
    expect(cycle.json().detail).toContain("cycle");
    expect(await f.dates()).toEqual(before);
  } finally {
    await f.app.close();
  }
});

test("autoshift honors outside predecessors and invalidates confirmation when they change", async () => {
  const f = await fixture();
  try {
    const created = await f.send("POST", "/api/v1/tickets", {
      spaceId: "space-core",
      typeId: "type-task",
      title: "Outside predecessor",
    });
    expect(created.statusCode, created.body).toBe(201);
    let external = created.json<Ticket>();
    const dated = await f.send("PATCH", `/api/v1/tickets/${external.key}`, {
      version: external.version,
      startDate: "2026-12-01",
      endDate: "2026-12-12",
    });
    expect(dated.statusCode, dated.body).toBe(200);
    external = dated.json<Ticket>();
    const type = (await f.app.db.prepare("SELECT id FROM link_types WHERE key='blocks' AND is_test=0").get()) as {
      id: string;
    };
    expect(
      (await f.send("POST", `/api/v1/tickets/${external.key}/links`, { typeId: type.id, targetKey: f.b.key }))
        .statusCode,
    ).toBe(200);
    const input = { ...f.input, version: (await f.get(f.a.key)).version };
    const preview = await f.command({ action: "dates-preview", input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().changes[1].after).toEqual({ startDate: "2026-12-13", endDate: "2026-12-15" });
    external = await f.get(external.key);
    expect(
      (await f.send("PATCH", `/api/v1/tickets/${external.key}`, { version: external.version, endDate: "2026-12-14" }))
        .statusCode,
    ).toBe(200);
    const stale = await f.command({
      action: "dates-apply",
      input,
      previewId: preview.json().previewId,
      requestId: "outside",
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect((await f.get(f.b.key)).startDate).toBe("2026-12-04");
  } finally {
    await f.app.close();
  }
});

test("more than fifty readable tasks can be previewed without writes", async () => {
  const f = await fixture();
  try {
    await insertLoadTickets(f.app.db, "space-core", 51, () => ({
      statusId: f.a.statusId,
      title: "Extended schedule fixture",
      fields: {},
    }));
    const db = f.app.db;
    await db
      .prepare(
        "UPDATE tickets SET start_date='2026-12-04',end_date='2026-12-06' WHERE title='Extended schedule fixture'",
      )
      .run();
    const rows = (await db.prepare("SELECT id FROM tickets WHERE title='Extended schedule fixture'").all()) as {
      id: string;
    }[];
    const type = (await db.prepare("SELECT id FROM link_types WHERE key='blocks' AND is_test=0").get()) as {
      id: string;
    };
    for (const row of rows)
      await db
        .prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES(?,?,?,?,NULL,0)")
        .run("extended-" + row.id, type.id, f.a.id, row.id);
    const before = await f.dates(),
      preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().changes).toHaveLength(54);
    expect(await f.dates()).toEqual(before);
  } finally {
    await f.app.close();
  }
});

test("a paginated roadmap projects readable predecessor links outside the page", async () => {
  const f = await fixture();
  try {
    const result = await f.app.inject({
      url: "/api/v1/integrations/yourdash/tickets?" + new URLSearchParams({ q: f.b.key, limit: "1", offset: "0" }),
      headers: { authorization: assertion("ys-test-admin", "work:read") },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().items).toHaveLength(1);
    const dimensions = result.json().items[0].timeline.dimensions;
    expect(dimensions.predecessors).toContain(f.a.key);
    expect(dimensions.links.some((link: { key: string }) => link.key === f.a.key)).toBe(true);
    expect(dimensions.dependencyIncomplete).toBe(false);
  } finally {
    await f.app.close();
  }
});

test("without autoshift preview explains conflicts, keeps dependent dates and binds reviewed constraints", async () => {
  const f = await fixture();
  try {
    const input = { ...f.input, autoShift: false };
    const before = await f.dates();
    const preview = await f.command({ action: "dates-preview", input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().changes).toEqual([
      expect.objectContaining({ key: f.a.key, reason: "requested", causedByKeys: [] }),
    ]);
    expect(preview.json().warnings).toEqual([{ code: "DEPENDENCY_CONFLICT", key: f.a.key, relatedKey: f.b.key }]);
    expect(await f.dates()).toEqual(before);
    const dependent = await f.get(f.b.key);
    await f.send("PATCH", `/api/v1/tickets/${dependent.key}`, {
      version: dependent.version,
      startDate: "2026-12-10",
      endDate: "2026-12-12",
    });
    const afterExternal = await f.dates();
    const stale = await f.command({
      action: "dates-apply",
      input,
      previewId: preview.json().previewId,
      requestId: "off-stale",
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await f.dates()).toEqual(afterExternal);
    const current = await f.command({ action: "dates-preview", input });
    expect(current.json().warnings).toEqual([]);
    const applied = await f.command({
      action: "dates-apply",
      input,
      previewId: current.json().previewId,
      requestId: "off-current",
    });
    expect(applied.statusCode, applied.body).toBe(200);
    const after = await f.dates();
    expect(after[1]).toEqual(afterExternal[1]);
    expect(after[2]).toEqual(afterExternal[2]);
  } finally {
    await f.app.close();
  }
});

async function assignedAbsence(f: Awaited<ReturnType<typeof fixture>>) {
  const me = (await f.admin.request("GET", "/api/v1/me")).json();
  const b = await f.get(f.b.key);
  expect(
    (await f.send("PATCH", `/api/v1/tickets/${b.key}`, { version: b.version, people: { assigneeIds: [me.user.id] } }))
      .statusCode,
  ).toBe(200);
  const response = await f.send("POST", "/api/v1/tickets", {
    spaceId: "space-core",
    typeId: "type-absence",
    title: "Private absence fixture",
    startDate: "2026-12-08",
    endDate: "2026-12-08",
    people: { assigneeIds: [me.user.id] },
    values: { absence_reason: "Private reason must never appear" },
  });
  expect(response.statusCode, response.body).toBe(201);
  return { absence: response.json<Ticket>(), person: me.user };
}

test("proposed dates expose only generic absence risks, propagate through the chain and never reschedule for leave", async () => {
  const f = await fixture();
  try {
    const { absence, person } = await assignedAbsence(f);
    const before = await f.dates();
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(
      preview.json().changes.map((change: { reason: string; causedByKeys: string[] }) => ({
        reason: change.reason,
        causedByKeys: change.causedByKeys,
      })),
    ).toEqual([
      { reason: "requested", causedByKeys: [] },
      { reason: "dependency", causedByKeys: [f.a.key] },
      { reason: "dependency", causedByKeys: [f.b.key] },
    ]);
    expect(preview.json().warnings).toEqual([
      { code: "ABSENCE_RISK", key: f.b.key },
      { code: "ABSENCE_RISK", key: f.c.key },
    ]);
    for (const secret of [absence.key, absence.title, person.name, "Private reason must never appear"])
      expect(preview.body).not.toContain(secret);
    expect(await f.dates()).toEqual(before);
    const applied = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "risk-not-blocker",
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await f.get(f.b.key)).toMatchObject({ startDate: "2026-12-06", endDate: "2026-12-08" });
    expect(await f.get(f.c.key)).toMatchObject({ startDate: "2026-12-09", endDate: "2026-12-10" });
    for (const key of [f.a.key, f.b.key, f.c.key]) {
      const history = (await f.admin.request("GET", `/api/v1/tickets/${key}/history`)).json().items;
      expect(history.some((row: { field: string }) => row.field === "endDate")).toBe(true);
    }
    const undo = await f.command({ action: "dates-undo", operationId: "risk-not-blocker" });
    expect(undo.statusCode, undo.body).toBe(200);
    const restored = await f.dates();
    expect(restored.map(({ key, startDate, endDate }) => ({ key, startDate, endDate }))).toEqual(
      before.map(({ key, startDate, endDate }) => ({ key, startDate, endDate })),
    );
  } finally {
    await f.app.close();
  }
});

test("changed availability invalidates confirmation atomically; hidden leave and hidden assignment fields disclose no risk", async () => {
  const f = await fixture();
  try {
    await grantScenarioRights(f.admin, f.ben, "space-core", { view: ["all"], dates: ["all"], bulk: ["all"] });
    const beforePreview = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(beforePreview.statusCode, beforePreview.body).toBe(200);
    expect(beforePreview.json().warnings).toEqual([]);
    const { absence } = await assignedAbsence(f);
    // Refresh only the preview after assigning: the new source version is unchanged,
    // while the dependent version is now part of the reviewed graph.
    const available = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(available.statusCode, available.body).toBe(200);
    expect(available.json().warnings.some((warning: { code: string }) => warning.code === "ABSENCE_RISK")).toBe(true);
    const leave = await f.get(absence.key);
    await f.send("PATCH", `/api/v1/tickets/${leave.key}`, {
      version: leave.version,
      startDate: "2026-12-20",
      endDate: "2026-12-20",
    });
    const before = await f.dates(),
      history = await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
    const stale = await f.command(
      { action: "dates-apply", input: f.input, previewId: available.json().previewId, requestId: "risk-stale" },
      "ys-test-ben",
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await f.dates()).toEqual(before);
    expect(await f.app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(history);
    expect(
      await f.app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id='risk-stale'").get(),
    ).toEqual({ n: 0 });
    let changed = await f.get(leave.key);
    await f.send("PATCH", `/api/v1/tickets/${leave.key}`, {
      version: changed.version,
      startDate: "2026-12-08",
      endDate: "2026-12-08",
    });
    changed = await f.get(leave.key);
    await f.send("PUT", `/api/v1/tickets/${leave.key}/visibility`, {
      version: changed.version,
      visibility: "hidden",
      allow: [],
    });
    const hidden = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect(hidden.json().warnings).toEqual([]);
    expect(hidden.body).not.toContain(absence.key);
    expect(hidden.body).not.toContain(absence.title);
    // Restore only the synthetic leave's visibility, proving that masking assignments
    // (rather than the earlier hidden-card state) suppresses the warning below.
    const hiddenLeave = await f.get(leave.key);
    expect(
      (
        await f.send("PUT", `/api/v1/tickets/${leave.key}/visibility`, {
          version: hiddenLeave.version,
          visibility: "open",
          allow: [],
        })
      ).statusCode,
    ).toBe(200);
    const visibleAgain = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(visibleAgain.json().warnings.some((warning: { code: string }) => warning.code === "ABSENCE_RISK")).toBe(
      true,
    );
    // An effective field mask must suppress availability inference as well.
    await f.app.db
      .prepare(
        "INSERT INTO ticket_fields(id,key,name,kind,created_at,updated_at) VALUES('roadmap-assignment-mask','assignee','Fixture assignment mask','text',1,1)",
      )
      .run();
    await f.app.db
      .prepare("INSERT INTO field_masks(field_id,profile_id) SELECT 'roadmap-assignment-mask',id FROM access_profiles")
      .run();
    const masked = await f.command({ action: "dates-preview", input: f.input }, "ys-test-ben");
    expect(masked.statusCode, masked.body).toBe(200);
    expect(masked.json().warnings).toEqual([]);
    expect(
      masked
        .json()
        .availability.every(
          (impact: { state: string; personId?: string; personName?: string; periods?: unknown[] }) =>
            impact.state === "unknown" && !impact.personId && !impact.personName && !impact.periods,
        ),
    ).toBe(true);
  } finally {
    await f.app.close();
  }
});

test("autoshift off masks inaccessible dependency identities and reports incoming conflicts without writes", async () => {
  const f = await fixture();
  try {
    await grantScenarioRights(f.admin, f.ben, "space-core", { view: ["all"], dates: ["all"] });
    const b = await f.get(f.b.key);
    await f.send("PUT", `/api/v1/tickets/${b.key}/visibility`, { version: b.version, visibility: "hidden", allow: [] });
    const input = { ...f.input, autoShift: false };
    const preview = await f.command({ action: "dates-preview", input }, "ys-test-ben");
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().warnings).toEqual([{ code: "DEPENDENCY_UNAVAILABLE", key: f.a.key }]);
    expect(preview.body).not.toContain(b.key);
    expect(preview.body).not.toContain(b.title);
    const source = await f.get(f.a.key);
    const incoming = await f.command({
      action: "dates-preview",
      input: {
        key: f.b.key,
        version: (await f.get(f.b.key)).version,
        startDate: "2026-12-02",
        endDate: "2026-12-06",
        autoShift: false,
      },
    });
    expect(incoming.statusCode, incoming.body).toBe(200);
    expect(incoming.json().warnings).toContainEqual({
      code: "DEPENDENCY_CONFLICT",
      key: f.b.key,
      relatedKey: source.key,
    });
  } finally {
    await f.app.close();
  }
});

test("inactive assignees produce generic chain availability warnings without becoming blockers", async () => {
  const f = await fixture();
  try {
    const ben = (await f.ben.request("GET", "/api/v1/me")).json().user;
    const b = await f.get(f.b.key);
    expect(
      (await f.send("PATCH", `/api/v1/tickets/${b.key}`, { version: b.version, people: { assigneeIds: [ben.id] } }))
        .statusCode,
    ).toBe(200);
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.json().warnings).toEqual([]);
    await f.app.db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(ben.id);
    const unavailable = await f.command({ action: "dates-preview", input: f.input });
    expect(unavailable.statusCode, unavailable.body).toBe(200);
    expect(unavailable.json().warnings).toEqual([
      { code: "AVAILABILITY_UNAVAILABLE", key: f.b.key },
      { code: "AVAILABILITY_UNAVAILABLE", key: f.c.key },
    ]);
    expect(unavailable.body).not.toContain(ben.name);
    const before = await f.dates();
    const stale = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "employee-stale",
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await f.dates()).toEqual(before);
    const applied = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: unavailable.json().previewId,
      requestId: "employee-reviewed",
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await f.get(f.b.key)).toMatchObject({ startDate: "2026-12-06", endDate: "2026-12-08" });
    const done = (await f.app.db
      .prepare(
        "SELECT s.id FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id WHERE sc.type_id='type-task' AND s.category='done' ORDER BY s.position LIMIT 1",
      )
      .get()) as { id: string };
    await f.app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(done.id, f.b.id);
    const tail = await f.get(f.c.key);
    const completedPredecessor = await f.command({
      action: "dates-preview",
      input: {
        key: tail.key,
        version: tail.version,
        startDate: tail.startDate,
        endDate: tail.endDate,
        autoShift: true,
      },
    });
    expect(completedPredecessor.statusCode, completedPredecessor.body).toBe(200);
    expect(completedPredecessor.json().warnings).toEqual([]);
  } finally {
    await f.app.close();
  }
});

const syntheticCalendar = { week: [[], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], []] };
async function capacityProfile(f: Awaited<ReturnType<typeof fixture>>, id: string, hours: number) {
  await f.app.db
    .prepare(
      "INSERT INTO catalog_profiles(user_id,username,availability_hours,timezone,synced_at,revision,masks) VALUES(?,?,?,'UTC',1,1,'{}') ON CONFLICT(user_id) DO UPDATE SET availability_hours=excluded.availability_hours,timezone='UTC',revision=catalog_profiles.revision+1",
    )
    .run(id, "synthetic", hours);
}
test("preview binds partial-day capacity and source changes without changing manual commitments", async () => {
  const f = await fixture({
    calendars: { "ys-test-admin": syntheticCalendar },
    fields: { startMinute: "shift_start", endMinute: "shift_end" },
  });
  try {
    const me = (await f.admin.request("GET", "/api/v1/me")).json().user;
    await capacityProfile(f, me.id, 20);
    const fieldIds = [];
    for (const key of ["shift_start", "shift_end"]) {
      const r = await f.send("POST", "/api/v1/fields", { key, name: key, kind: "number", multiple: false });
      expect(r.statusCode, r.body).toBe(201);
      fieldIds.push(r.json().id);
    }
    const type = (await f.admin.request("GET", "/api/v1/ticket-types"))
      .json()
      .items.find((t: { id: string }) => t.id === "type-absence");
    expect(
      (await f.send("PATCH", "/api/v1/ticket-types/type-absence", { fieldIds: [...type.fieldIds, ...fieldIds] }))
        .statusCode,
    ).toBe(200);
    const { absence } = await assignedAbsence(f);
    expect(
      (
        await f.send("PATCH", `/api/v1/tickets/${absence.key}`, {
          version: absence.version,
          values: { shift_start: 540, shift_end: 780 },
        })
      ).statusCode,
    ).toBe(200);
    const before = await f.dates(),
      preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    const impact = preview.json().availability.find((x: { personId: string }) => x.personId === me.id);
    expect(impact).toMatchObject({
      key: f.b.key,
      role: "assignee",
      from: "2026-12-06",
      to: "2026-12-08",
      state: "absence-risk",
      availableHours: 6,
      periods: [{ startDate: "2026-12-08", endDate: "2026-12-08", startMinute: 540, endMinute: 780 }],
    });
    expect(preview.json().changes[0].after).toEqual({ startDate: f.input.startDate, endDate: f.input.endDate });
    expect(await f.dates()).toEqual(before);
    expect(preview.body).not.toContain("Private reason must never appear");
    await capacityProfile(f, me.id, 0);
    const stale = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "capacity-stale",
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await f.dates()).toEqual(before);
    const zero = await f.command({ action: "dates-preview", input: f.input });
    expect(zero.json().availability.find((x: { personId: string }) => x.personId === me.id).availableHours).toBe(0);
    await f.app.db
      .prepare(`UPDATE catalog_profiles SET masks='{"availabilityHours":"hidden"}' WHERE user_id=?`)
      .run(me.id);
    const masked = await f.command({ action: "dates-preview", input: f.input });
    expect(
      masked.json().availability.find((x: { personId: string }) => x.personId === me.id).availableHours,
    ).toBeUndefined();
    const confirmed = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: masked.json().previewId,
      requestId: "capacity-explicit-confirm",
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect((await f.get(f.a.key)).endDate).toBe(f.input.endDate);
    const undone = await f.command({ action: "dates-undo", operationId: confirmed.json().operationId });
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await f.dates()).map(({ key, startDate, endDate }) => ({ key, startDate, endDate }))).toEqual(
      before.map(({ key, startDate, endDate }) => ({ key, startDate, endDate })),
    );
  } finally {
    await f.app.close();
  }
});
test("configured reviewer role contributes scoped absence risk and role changes invalidate confirmation", async () => {
  const f = await fixture({ calendars: { "ys-test-admin": syntheticCalendar } });
  try {
    const me = (await f.admin.request("GET", "/api/v1/me")).json().user;
    await capacityProfile(f, me.id, 20);
    const { absence } = await assignedAbsence(f);
    const b = await f.get(f.b.key);
    expect(
      (
        await f.send("PATCH", `/api/v1/tickets/${b.key}`, {
          version: b.version,
          people: { assigneeIds: [], reviewerIds: [me.id] },
        })
      ).statusCode,
    ).toBe(200);
    await f.app.db.prepare(`UPDATE scheme_statuses SET responsible_roles='["tester"]' WHERE id=?`).run(b.statusId);
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().availability).toContainEqual(
      expect.objectContaining({
        key: b.key,
        personId: me.id,
        role: "tester",
        state: "absence-risk",
        from: "2026-12-06",
        to: "2026-12-08",
      }),
    );
    expect(preview.json().warnings).toContainEqual({ code: "ABSENCE_RISK", key: f.c.key });
    expect(preview.body).not.toContain(absence.key);
    expect(preview.body).not.toContain("Private reason must never appear");
    await f.app.db.prepare(`UPDATE scheme_statuses SET responsible_roles='["assignees"]' WHERE id=?`).run(b.statusId);
    const stale = await f.command({
      action: "dates-apply",
      input: f.input,
      previewId: preview.json().previewId,
      requestId: "role-stale",
    });
    expect(stale.statusCode, stale.body).toBe(409);
  } finally {
    await f.app.close();
  }
});

test("configured PM and design lead are resolved from the ticket's visible stable organization fields", async () => {
  const f = await fixture({ calendars: { "ys-test-admin": syntheticCalendar } });
  try {
    const me = (await f.admin.request("GET", "/api/v1/me")).json().user;
    await capacityProfile(f, me.id, 20);
    const team = await f.send("POST", "/api/v1/feature-teams", {
      name: "Synthetic capacity PM",
      pmId: me.id,
      memberIds: [],
    });
    expect(team.statusCode, team.body).toBe(201);
    const guild = await f.send("POST", "/api/v1/guilds", {
      name: "Synthetic capacity GD",
      leadId: me.id,
      memberIds: [],
      isGameDesign: true,
    });
    expect(guild.statusCode, guild.body).toBe(201);
    const b = await f.get(f.b.key);
    const changed = await f.send("PATCH", `/api/v1/tickets/${b.key}`, {
      version: b.version,
      values: { team: team.json().id, stream: [guild.json().id] },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    await f.app.db.prepare(`UPDATE scheme_statuses SET responsible_roles='["pm","gd"]' WHERE id=?`).run(b.statusId);
    const preview = await f.command({ action: "dates-preview", input: f.input });
    expect(preview.statusCode, preview.body).toBe(200);
    for (const role of ["pm", "gd"])
      expect(preview.json().availability).toContainEqual(
        expect.objectContaining({
          key: b.key,
          personId: me.id,
          role,
          state: "available",
          availableHours: 8,
          from: "2026-12-06",
          to: "2026-12-08",
        }),
      );
  } finally {
    await f.app.close();
  }
});

test("preserving gaps moves a chain in either direction, unlike conflict-only shifts", async () => {
  const f = await fixture();
  try {
    for (const [t, startDate, endDate] of [
      [f.b, "2026-12-09", "2026-12-11"],
      [f.c, "2026-12-14", "2026-12-15"],
    ] as const) {
      const current = await f.get(t.key);
      const r = await f.send("PATCH", "/api/v1/tickets/" + t.key, { version: current.version, startDate, endDate });
      expect(r.statusCode, r.body).toBe(200);
    }
    const before = await f.dates();
    const only = await f.command({ action: "dates-preview", input: f.input });
    expect(only.json().changes).toHaveLength(1);
    const input = { ...f.input, preserveGaps: true };
    const plan = await f.command({ action: "dates-preview", input });
    expect(plan.statusCode, plan.body).toBe(200);
    expect(plan.json().changes.map((c: { after: { startDate: string } }) => c.after.startDate)).toEqual([
      "2026-12-01",
      "2026-12-11",
      "2026-12-16",
    ]);
    expect(plan.json().changes[2].causedByKeys).toEqual([f.b.key]);
    const earlier = await f.command({
      action: "dates-preview",
      input: { ...input, startDate: "2026-11-29", endDate: "2026-12-01" },
    });
    expect(earlier.json().changes.map((c: { after: { startDate: string } }) => c.after.startDate)).toEqual([
      "2026-11-29",
      "2026-12-07",
      "2026-12-12",
    ]);
    expect(await f.dates()).toEqual(before);
    const apply = await f.command({
      action: "dates-apply",
      input,
      previewId: plan.json().previewId,
      requestId: "shift-with-gaps-1",
    });
    expect(apply.statusCode, apply.body).toBe(200);
    expect((await f.get(f.c.key)).endDate).toBe("2026-12-17");
    const undo = await f.command({ action: "dates-undo", operationId: apply.json().operationId });
    expect(undo.statusCode, undo.body).toBe(200);
    expect((await f.get(f.c.key)).endDate).toBe("2026-12-15");
  } finally {
    await f.app.close();
  }
});

test("editing a dependency reuses Task relation rules and rejects a stale direction", async () => {
  const f = await fixture();
  try {
    const current = await f.get(f.a.key);
    const link = current.relations.links.find((l) => l.ticket.available && l.ticket.key === f.b.key)!;
    const update = {
      action: "dependency-update",
      key: f.a.key,
      linkId: link.id,
      version: current.version,
      previousTypeId: link.typeId,
      previousDirection: link.direction,
      typeId: link.typeId,
      direction: "in",
    };
    const changed = await f.command(update);
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await f.get(f.a.key)).relations.links.find((l) => l.id === link.id)).toMatchObject({ direction: "in" });
    expect((await f.command(update)).statusCode).toBe(409);
    expect((await f.get(f.b.key)).relations.links.find((l) => l.id === link.id)).toMatchObject({ direction: "out" });
  } finally {
    await f.app.close();
  }
});

test("a chosen event does not auto-shift, even if a predecessor runs past it", async () => {
  const f = await fixture();
  try {
    const input = { ...f.input, milestones: [f.b.key], preserveGaps: true };
    const plan = await f.command({ action: "dates-preview", input });
    expect(plan.statusCode, plan.body).toBe(200);
    expect(plan.json().changes.map((c: { key: string }) => c.key)).toEqual([f.a.key]);
    expect(plan.json().warnings).toContainEqual({ key: f.b.key, relatedKey: f.a.key, code: "DEPENDENCY_CONFLICT" });
    expect(
      (
        await f.command({
          action: "dates-apply",
          input,
          previewId: plan.json().previewId,
          requestId: "fixed-event-check",
        })
      ).statusCode,
    ).toBe(200);
    expect((await f.get(f.b.key)).endDate).toBe(f.b.endDate);
  } finally {
    await f.app.close();
  }
});
