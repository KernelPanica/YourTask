import { beforeEach, afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ConsolidationCommand, Ticket, TicketType, StatusScheme } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { makeReader } from "./scenario-rights.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function post(path: string, body?: unknown) {
  return admin.request("POST", path, body, await csrf(admin));
}
async function space(name: string) {
  const r = await post("/api/v1/spaces", { name });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as string;
}
async function card(
  spaceId: string,
  title: string,
  typeId = "type-task",
  values?: Record<string, string>,
): Promise<Ticket> {
  const r = await post("/api/v1/tickets", { spaceId, typeId, title });
  expect(r.statusCode, r.body).toBe(201);
  if (values) {
    const update = await admin.request(
      "PATCH",
      `/api/v1/tickets/${r.json().key}`,
      { version: r.json().version, values },
      await csrf(admin),
    );
    expect(update.statusCode, update.body).toBe(200);
    return update.json();
  }
  return r.json();
}
async function caps(command: ConsolidationCommand) {
  const r = await post("/api/v1/consolidation/capabilities", command);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
test("all-matching selection is bounded, exclusions are reversible and newly matching records require explicit re-review", async () => {
  const s = await space("Stable membership fixture"),
    a = await card(s, "First"),
    b = await card(s, "Second");
  const body: ConsolidationCommand = {
    selection: { query: `space = "${s}"`, includeDescendants: false, excludeKeys: [b.key] },
    action: { kind: "edit", patch: { priority: "high" } },
  };
  const displayed = await caps(body);
  expect(displayed.count).toBe(1);
  expect(displayed.maximum).toBe(200);
  const newCard = await card(s, "New match after display");
  const blocked = await post("/api/v1/consolidation/preview", {
    ...body,
    selection: { ...body.selection, expectedDigest: displayed.selectionDigest },
  });
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(blocked.body).toContain("Matching membership changed");
  const refreshed = await caps(body);
  expect(refreshed.items.map((row: { key: string }) => row.key).sort()).toEqual([a.key, newCard.key].sort());
  const p = await post("/api/v1/consolidation/preview", {
    ...body,
    selection: { ...body.selection, expectedDigest: refreshed.selectionDigest },
  });
  expect(p.statusCode, p.body).toBe(200);
  expect((await post(`/api/v1/consolidation/${p.json().id}/confirm`)).statusCode).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${b.key}`)).json().priority).toBe(b.priority);
  expect((await caps({ ...body, selection: { ...body.selection, excludeKeys: [] } })).count).toBe(3);
});
test("forty explicit tickets in two spaces plus a shared descendant transition to separate targets atomically and notify once", async () => {
  const a = await space("Forty source A"),
    b = await space("Forty source B");
  const typeResponse = await post("/api/v1/ticket-types", {
    name: "Synthetic package workflow",
    color: "#556677",
    icon: "flag",
    fieldIds: ["field-work-scope"],
  });
  expect(typeResponse.statusCode, typeResponse.body).toBe(201);
  const type = typeResponse.json() as TicketType;
  const schemeResponse = await admin.request(
    "PUT",
    `/api/v1/ticket-types/${type.id}/scheme`,
    {
      spaceId: null,
      strictOrder: false,
      statuses: [
        {
          name: "Synthetic queue",
          category: "queue",
          waiting: false,
          outcomes: [],
          requirements: [],
          responsibleRoles: [],
          freezeRequirements: false,
        },
        {
          name: "Synthetic doing",
          category: "in_progress",
          waiting: false,
          outcomes: [],
          requirements: [{ kind: "field", fieldKey: "work_scope" }],
          responsibleRoles: [],
          freezeRequirements: false,
        },
        {
          name: "Synthetic review",
          category: "in_progress",
          waiting: false,
          outcomes: [],
          requirements: [{ kind: "field", fieldKey: "work_scope" }],
          responsibleRoles: [],
          freezeRequirements: false,
        },
        {
          name: "Synthetic cancelled",
          category: "done",
          waiting: false,
          outcomes: ["cancelled"],
          requirements: [],
          responsibleRoles: [],
          freezeRequirements: false,
        },
      ],
    },
    await csrf(admin),
  );
  expect(schemeResponse.statusCode, schemeResponse.body).toBe(200);
  const scheme = schemeResponse.json() as StatusScheme;
  const watcher = (await signIn(app, { login: "anna" })).user,
    watcherId = (await watcher.request("GET", "/api/v1/me")).json().user.id;
  for (const spaceId of [a, b]) await makeReader(app, watcher, spaceId);
  const cards: Ticket[] = [];
  for (let i = 0; i < 40; i++) {
    const c = await card(
      i % 2 ? a : b,
      `Synthetic page choice ${i}`,
      type.id,
      i === 39 ? undefined : { work_scope: "Explicit synthetic scope" },
    );
    cards.push(c);
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role) VALUES(?,?,'watcher')")
      .run(c.id, watcherId);
  }
  for (const parent of cards.slice(0, 2))
    expect((await post(`/api/v1/tickets/${cards[39]!.key}/parents`, { parentKey: parent.key })).statusCode).toBe(200);
  const input: ConsolidationCommand = {
    selection: { keys: cards.slice(0, 39).map((c) => c.key), includeDescendants: true },
    action: {
      kind: "edit",
      patch: { priority: "high" },
      statusTargets: [
        { keys: cards.filter((c) => c.spaceId === a).map((c) => c.key), status: "Synthetic doing" },
        { keys: cards.filter((c) => c.spaceId === b).map((c) => c.key), status: "Synthetic review" },
      ],
      tags: ["synthetic-package"],
    },
  };
  const before = await app.db.prepare("SELECT id,version,status_id,priority,tags FROM tickets ORDER BY id").all();
  const failed = await post("/api/v1/consolidation/preview", input);
  expect(failed.statusCode, failed.body).toBe(422);
  expect(failed.json().packageResult).toMatchObject({ atomic: true, phase: "preview", outcome: "rejected" });
  expect(failed.json().packageResult.rows).toHaveLength(40);
  expect(failed.json().packageResult.rows.every((row: { state: string }) => row.state === "not_applied")).toBe(true);
  expect(failed.json().packageResult.conflicts.length).toBeGreaterThan(0);
  expect(await app.db.prepare("SELECT id,version,status_id,priority,tags FROM tickets ORDER BY id").all()).toEqual(
    before,
  );
  expect(await app.db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id=?").get(watcherId)).toEqual({
    n: 0,
  });
  const last = (await admin.request("GET", `/api/v1/tickets/${cards[39]!.key}`)).json() as Ticket;
  expect(
    (
      await admin.request(
        "PATCH",
        `/api/v1/tickets/${last.key}`,
        { version: last.version, values: { work_scope: "Reviewed missing requirement" } },
        await csrf(admin),
      )
    ).statusCode,
  ).toBe(200);
  const displayed = await caps(input);
  expect(displayed.count).toBe(40);
  expect(displayed.statusGroups).toHaveLength(2);
  const p = await post("/api/v1/consolidation/preview", {
    ...input,
    selection: { ...input.selection, expectedDigest: displayed.selectionDigest },
  });
  expect(p.statusCode, p.body).toBe(200);
  expect(p.json().count).toBe(40);
  expect(await app.db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id=?").get(watcherId)).toEqual({
    n: 0,
  });
  const confirmed = await post(`/api/v1/consolidation/${p.json().id}/confirm`);
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  expect(new Set(confirmed.json().keys).size).toBe(40);
  expect((await post(`/api/v1/consolidation/${p.json().id}/confirm`)).statusCode).toBe(200);
  const rows = (await app.db.prepare("SELECT space_id,status_id,priority,tags FROM tickets").all()) as {
    space_id: string;
    status_id: string;
    priority: string;
    tags: string;
  }[];
  for (const row of rows) {
    expect(row.status_id).toBe(
      scheme.statuses.find((status) => status.name === (row.space_id === a ? "Synthetic doing" : "Synthetic review"))!
        .id,
    );
    expect(row.priority).toBe("high");
    expect(JSON.parse(row.tags)).toEqual(["synthetic-package"]);
  }
  const queued = (await app.db
    .prepare("SELECT id,payload FROM event_queue WHERE user_id=? AND channel='bell'")
    .all(watcherId)) as { id: string; payload: string }[];
  expect(queued).toHaveLength(1);
  const { notifier } = await import("../src/notifications/service.js");
  await notifier(app.db).dispatch(queued.map((row) => row.id));
  const messages = (await app.db.prepare("SELECT payload FROM notifications WHERE user_id=?").all(watcherId)) as {
    payload: string;
  }[];
  expect(messages).toHaveLength(1);
  expect(
    new Set((JSON.parse(messages[0]!.payload).entries as { ticketId: string }[]).map((entry) => entry.ticketId)).size,
  ).toBe(40);
  const undo = await post(`/api/v1/consolidation/${p.json().id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_parents WHERE child_id=?").get(last.id)).toEqual({
    n: 2,
  });
}, 30000);
test("explicit tree filter scope preserves cross-space membership while default scope and current ACL remain restrictive", async () => {
  const a = await space("Tree scope A"),
    b = await space("Tree scope B"),
    visible = await card(a, "Public synthetic row"),
    hidden = await card(b, "Hidden synthetic row");
  const query = `space in ("${a}","${b}")`;
  const get = (scope: boolean, actor = admin) =>
    actor.request(
      "GET",
      `/api/v1/tree?spaceId=${a}&q=${encodeURIComponent(query)}${scope ? "&queryScope=filter" : ""}`,
    );
  const ordinary = await get(false);
  expect(ordinary.statusCode, ordinary.body).toBe(200);
  expect(JSON.stringify(ordinary.json())).toContain(visible.key);
  expect(JSON.stringify(ordinary.json())).not.toContain(hidden.key);
  const explicit = await get(true);
  expect(explicit.statusCode, explicit.body).toBe(200);
  expect(
    (Object.values(explicit.json().nodes) as { available?: boolean }[]).filter((node) => node.available),
  ).toHaveLength(2);
  const reader = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, reader, a);
  const restricted = await get(true, reader);
  expect(restricted.statusCode, restricted.body).toBe(200);
  expect(restricted.body).toContain(visible.key);
  expect(restricted.body).not.toContain(hidden.key);
  expect(restricted.body).not.toContain(hidden.title);
  await app.db.prepare("DELETE FROM access_grants WHERE space_id=?").run(a);
  const noAccess = await get(true, reader);
  expect(noAccess.statusCode).toBe(404);
  expect(noAccess.body).not.toContain(visible.title);
});
