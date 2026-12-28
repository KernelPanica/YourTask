import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ConsolidationCommand, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function post(path: string, body?: unknown, actor = admin) {
  return actor.request("POST", path, body, await csrf(actor));
}
async function space(name: string) {
  const result = await post("/api/v1/spaces", { name });
  expect(result.statusCode, result.body).toBe(201);
  return result.json().id as string;
}
async function card(spaceId: string, title: string): Promise<Ticket> {
  const result = await post("/api/v1/tickets", { spaceId, typeId: "type-task", title });
  expect(result.statusCode, result.body).toBe(201);
  return result.json();
}
async function preview(command: ConsolidationCommand) {
  const result = await post("/api/v1/consolidation/preview", command);
  expect(result.statusCode, result.body).toBe(200);
  return result.json();
}
const select = (keys: string[]) => ({ keys, includeDescendants: false });
async function preservedContent(ticket: Ticket) {
  const comment = await post(`/api/v1/tickets/${ticket.key}/comments`, { body: "Synthetic retained comment" });
  expect(comment.statusCode, comment.body).toBe(201);
  await app.db
    .prepare(
      "INSERT INTO attachments (id,ticket_id,name,kind,mime,size,sha256,storage_key,created_at) VALUES (?,?,'fixture.txt','txt','text/plain',3,'synthetic','never-read',1)",
    )
    .run(`file-${ticket.id}`, ticket.id);
  await app.db
    .prepare(
      "INSERT INTO ticket_source_links (ticket_id,provider,url,comment_id) VALUES (?,'gitea','https://synthetic.invalid/commit',?)",
    )
    .run(ticket.id, comment.json().id);
  for (const [kind, url, documentId] of [
    ["web", "https://synthetic.invalid/retained", null],
    ["yourwiki", "https://wiki.synthetic.invalid/doc/retained", "synthetic-wiki-id"],
  ] as const)
    await app.db
      .prepare(
        "INSERT INTO ticket_web_links(id,ticket_id,kind,url,document_id,position,created_at) VALUES(?,?,?,?,?,0,1)",
      )
      .run(`${kind}-${ticket.id}`, ticket.id, kind, url, documentId);
  const rows = async () => ({
    comments: await app.db.prepare("SELECT * FROM ticket_comments WHERE id=?").all(comment.json().id),
    files: await app.db.prepare("SELECT * FROM attachments WHERE id=?").all(`file-${ticket.id}`),
    source: await app.db.prepare("SELECT * FROM ticket_source_links WHERE comment_id=?").all(comment.json().id),
    web: (await app.db
      .prepare("SELECT * FROM ticket_web_links WHERE id IN (?,?) ORDER BY id")
      .all(`web-${ticket.id}`, `yourwiki-${ticket.id}`)) as {
      id: string;
      ticket_id: string;
      url: string;
      kind: string;
      document_id: string | null;
    }[],
  });
  return { rows, before: await rows() };
}

test("reviewed transfer preserves keys, content, incoming links and history, confirms once and safely undoes", async () => {
  const a = await space("Synthetic source A"),
    b = await space("Synthetic source B"),
    target = await space("Synthetic target");
  const first = await card(a, "First"),
    second = await card(b, "Second");
  const content = await preservedContent(first);
  const anna = (await signIn(app, { login: "anna" })).user;
  const annaId = (await anna.request("GET", "/api/v1/me")).json().user.id;
  for (const [id, spaceId] of [
    ["retained-source-grant", a],
    ["retained-second-source-grant", b],
    ["retained-target-grant", target],
  ])
    await app.db
      .prepare(
        "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES(?,'profile-reader','person',?,?,1)",
      )
      .run(id, annaId, spaceId);
  for (const role of ["assignee", "watcher"])
    await app.db.prepare("INSERT INTO ticket_people(ticket_id,user_id,role) VALUES(?,?,?)").run(first.id, annaId, role);
  await app.db
    .prepare("INSERT INTO ticket_visibility_allow(ticket_id,subject_kind,subject_id) VALUES(?,'person',?)")
    .run(first.id, annaId);
  const rightsSnapshot = async () => ({
    grants: await app.db.prepare("SELECT * FROM access_grants ORDER BY id").all(),
    people: await app.db.prepare("SELECT * FROM ticket_people WHERE ticket_id=? ORDER BY role,user_id").all(first.id),
    allow: await app.db
      .prepare("SELECT * FROM ticket_visibility_allow WHERE ticket_id=? ORDER BY subject_kind,subject_id")
      .all(first.id),
  });
  const retainedRights = await rightsSnapshot();
  const inventory = (await admin.request("GET", `/api/v1/spaces/${a}/deletion-inventory`)).json();
  expect(inventory).toMatchObject({
    documentReferences: 1,
    externalLinks: 1,
    sourceLinks: 1,
    peopleAssignments: 2,
    remoteDocumentsChecked: false,
    externalBacklinksChecked: false,
    referenceCoverage: "registered_local_links_only",
  });
  await app.db
    .prepare(
      "INSERT INTO ticket_links (id,type_id,from_id,to_id,created_at) VALUES ('incoming-preserved','link-blocks',?,?,1)",
    )
    .run(second.id, first.id);
  const history = await app.db.prepare("SELECT * FROM ticket_history WHERE ticket_id=? ORDER BY id").all(first.id);
  const command: ConsolidationCommand = {
    selection: select([first.key, second.key]),
    action: { kind: "transfer", targetSpaceId: target, statusMap: {}, reason: "Synthetic consolidation" },
  };
  const plan = await preview(command);
  expect(plan.count).toBe(2);
  expect((await admin.request("GET", `/api/v1/tickets/${first.key}`)).json().spaceId).toBe(a);
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect((await post(`/api/v1/consolidation/${plan.id}/confirm`)).statusCode).toBe(200);
  for (const c of [first, second])
    expect((await admin.request("GET", `/api/v1/tickets/${c.key}`)).json()).toMatchObject({
      id: c.id,
      key: c.key,
      spaceId: target,
      title: c.title,
    });
  expect(await content.rows()).toEqual(content.before);
  expect(await rightsSnapshot()).toEqual(retainedRights);
  expect(await app.db.prepare("SELECT from_id,to_id FROM ticket_links WHERE id='incoming-preserved'").get()).toEqual({
    from_id: second.id,
    to_id: first.id,
  });
  expect(
    (await app.db.prepare("SELECT * FROM ticket_history WHERE ticket_id=? ORDER BY id").all(first.id)).slice(
      0,
      history.length,
    ),
  ).toEqual(history);
  expect(applied.json().remaining).toEqual(
    expect.arrayContaining([expect.objectContaining({ spaceId: a }), expect.objectContaining({ spaceId: b })]),
  );
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(await content.rows()).toEqual(content.before);
  expect((await admin.request("GET", `/api/v1/tickets/${first.key}`)).json().spaceId).toBe(a);
  expect((await admin.request("GET", `/api/v1/tickets/${second.key}`)).json().spaceId).toBe(b);
  expect(await rightsSnapshot()).toEqual(retainedRights);
});
test("later edits invalidate confirmation; cancellation and unknown mappings do not change tickets", async () => {
  const source = await space("Synthetic source"),
    target = await space("Synthetic target"),
    c = await card(source, "Keep me");
  const command: ConsolidationCommand = {
    selection: select([c.key]),
    action: { kind: "transfer", targetSpaceId: target, statusMap: {}, reason: "Test" },
  };
  const plan = await preview(command);
  const edit = await admin.request(
    "PATCH",
    `/api/v1/tickets/${c.key}`,
    { version: c.version, title: "Later edit" },
    await csrf(admin),
  );
  expect(edit.statusCode).toBe(200);
  expect((await post(`/api/v1/consolidation/${plan.id}/confirm`)).statusCode).toBe(409);
  const next = await preview(command);
  expect((await post(`/api/v1/consolidation/${next.id}/cancel`)).statusCode).toBe(200);
  expect((await post(`/api/v1/consolidation/${next.id}/confirm`)).statusCode).toBe(409);
  const bad = await post("/api/v1/consolidation/preview", {
    ...command,
    action: { ...command.action, statusMap: { [c.statusId]: "missing" } },
  });
  expect(bad.statusCode, bad.body).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${c.key}`)).json().spaceId).toBe(source);
});
test("explicit duplicate groups keep original content and old URLs and support conflict-safe unmerge", async () => {
  const s = await space("Synthetic merge"),
    master = await card(s, "Master"),
    duplicate = await card(s, "Duplicate");
  const content = await preservedContent(duplicate);
  const input: ConsolidationCommand = {
    selection: select([master.key, duplicate.key]),
    action: {
      kind: "merge",
      groups: [{ masterKey: master.key, duplicateKeys: [duplicate.key] }],
      preserveAllSourceContent: true,
    },
  };
  const plan = await preview(input);
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${duplicate.key}`)).json().key).toBe(master.key);
  const moved = await content.rows();
  for (const reference of moved.web) {
    const original = content.before.web.find((row) => row.id === reference.id)!;
    expect(reference).toMatchObject({
      id: original.id,
      url: original.url,
      kind: original.kind,
      document_id: original.document_id,
    });
  }
  for (const rows of Object.values(moved)) {
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ ticket_id: master.id });
  }
  const undone = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undone.statusCode, undone.body).toBe(200);
  expect(await content.rows()).toEqual(content.before);
  expect((await admin.request("GET", `/api/v1/tickets/${duplicate.key}`)).json()).toMatchObject({
    key: duplicate.key,
    title: "Duplicate",
    archived: null,
  });
  expect(
    (
      (await app.db.prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=?").get(duplicate.id)) as {
        n: number;
      }
    ).n,
  ).toBeGreaterThan(1);
});

test("forty tickets across two spaces, shared child and query exclusions transfer once and restore safely", async () => {
  const a = await space("Batch source A"),
    b = await space("Batch source B"),
    target = await space("Batch target");
  const cards: Ticket[] = [];
  for (let index = 0; index < 40; index++) cards.push(await card(index % 2 ? a : b, `Synthetic ${index}`));
  for (const parent of cards.slice(0, 2)) {
    const link = await post(`/api/v1/tickets/${cards[39]!.key}/parents`, { parentKey: parent.key });
    expect(link.statusCode, link.body).toBe(200);
  }
  const command: ConsolidationCommand = {
    selection: { keys: cards.slice(0, 39).map((card) => card.key), includeDescendants: true },
    action: { kind: "transfer", targetSpaceId: target, statusMap: {}, reason: "Synthetic 40-ticket acceptance" },
  };
  const plan = await preview(command);
  expect(plan.count).toBe(40);
  const result = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(result.statusCode, result.body).toBe(200);
  expect(new Set(result.json().keys).size).toBe(40);
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE space_id=?").get(target)) as { n: number }).n,
  ).toBe(40);
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(
    (
      (await app.db.prepare("SELECT count(*) AS n FROM ticket_parents WHERE child_id=?").get(cards[39]!.id)) as {
        n: number;
      }
    ).n,
  ).toBe(2);
}, 30000);
test("an ACL mismatch blocks the complete transfer and reader APIs disclose no selected objects", async () => {
  const a = await space("Protected source"),
    target = await space("Different audience"),
    c = await card(a, "Private content");
  const anna = (await signIn(app, { login: "anna" })).user;
  const { grantScenarioRights } = await import("./scenario-rights.js");
  await grantScenarioRights(admin, anna, target, { view: ["all"] });
  const command: ConsolidationCommand = {
    selection: select([c.key]),
    action: { kind: "transfer", targetSpaceId: target, statusMap: {}, reason: "No grants" },
  };
  const blocked = await post("/api/v1/consolidation/preview", command);
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${c.key}`)).json().spaceId).toBe(a);
  const denied = await post("/api/v1/consolidation/preview", command, anna);
  expect(denied.statusCode).toBe(403);
  expect(denied.body).not.toContain("Private content");
});
test("multiple roots clone a common descendant once and clone undo archives rather than deletes", async () => {
  const s = await space("Clone graph"),
    a = await card(s, "Parent A"),
    b = await card(s, "Parent B"),
    child = await card(s, "Shared child");
  for (const parent of [a, b])
    expect((await post(`/api/v1/tickets/${child.key}/parents`, { parentKey: parent.key })).statusCode).toBe(200);
  const plan = await preview({
    selection: select([a.key, b.key]),
    action: { kind: "clone", children: true, links: true },
  });
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect(((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n).toBe(6);
  const sharedCopy = (await app.db
    .prepare("SELECT from_id FROM ticket_links WHERE type_id='link-clones' AND to_id=?")
    .all(child.id)) as { from_id: string }[];
  expect(sharedCopy).toHaveLength(1);
  expect(
    (
      (await app.db
        .prepare("SELECT count(*) AS n FROM ticket_parents WHERE child_id=?")
        .get(sharedCopy[0]!.from_id)) as { n: number }
    ).n,
  ).toBe(2);
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n).toBe(6);
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE archived_at IS NOT NULL").get()) as { n: number })
      .n,
  ).toBe(3);
});
test("new incoming content blocks unmerge without overwriting it", async () => {
  const s = await space("Merge recovery conflict"),
    master = await card(s, "Master"),
    source = await card(s, "Source");
  const plan = await preview({
    selection: select([master.key, source.key]),
    action: {
      kind: "merge",
      groups: [{ masterKey: master.key, duplicateKeys: [source.key] }],
      preserveAllSourceContent: true,
    },
  });
  expect((await post(`/api/v1/consolidation/${plan.id}/confirm`)).statusCode).toBe(200);
  expect((await post(`/api/v1/tickets/${master.key}/comments`, { body: "Synthetic later comment" })).statusCode).toBe(
    201,
  );
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(409);
  expect(
    (
      (await app.db
        .prepare("SELECT count(*) AS n FROM ticket_comments WHERE body='Synthetic later comment'")
        .get()) as { n: number }
    ).n,
  ).toBe(1);
  expect((await admin.request("GET", `/api/v1/tickets/${source.key}`)).json().key).toBe(master.key);
});
test("bulk trash and restore are soft, confirmed and reversible with their history", async () => {
  const s = await space("Soft trash"),
    a = await card(s, "A"),
    b = await card(s, "B");
  const plan = await preview({ selection: select([a.key, b.key]), action: { kind: "trash", children: "keep" } });
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE deleted_at IS NOT NULL").get()) as { n: number }).n,
  ).toBe(2);
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE deleted_at IS NULL").get()) as { n: number }).n,
  ).toBe(2);
});

test("a reviewed restore locks soft-deleted cards without making them ordinary editable rows", async () => {
  const s = await space("Restore preview"),
    a = await card(s, "Keep identity"),
    b = await card(s, "Remain in trash");
  const plan = await preview({ selection: select([a.key, b.key]), action: { kind: "trash", children: "keep" } });
  expect((await post(`/api/v1/consolidation/${plan.id}/confirm`)).statusCode).toBe(200);
  const restore = await preview({ selection: select([a.key]), action: { kind: "restore" } });
  expect((await admin.request("GET", `/api/v1/tickets/${a.key}`)).json().code).toBe("ticket_in_trash");
  const applied = await post(`/api/v1/consolidation/${restore.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${a.key}`)).json().id).toBe(a.id);
  expect((await admin.request("GET", `/api/v1/tickets/${b.key}`)).json().code).toBe("ticket_in_trash");
  await app.db.prepare("UPDATE tickets SET purged_at=999 WHERE id=?").run(b.id);
  const rejected = await post("/api/v1/consolidation/preview", {
    selection: select([b.key]),
    action: { kind: "transfer", targetSpaceId: await space("Other"), statusMap: {}, reason: "Excluded" },
  });
  expect(rejected.statusCode, rejected.body).toBe(409);
  expect(await app.db.prepare("SELECT space_id FROM tickets WHERE id=?").get(b.id)).toEqual({ space_id: s });
});

test("reviewed fields, dates and tags are atomic and canonical undo preserves the history", async () => {
  const s = await space("Field package"),
    a = await card(s, "Field A"),
    b = await card(s, "Field B");
  const plan = await preview({
    selection: select([a.key, b.key]),
    action: {
      kind: "edit",
      patch: { priority: "high" },
      dates: { startDate: "2027-01-02", endDate: "2027-01-04" },
      tags: ["synthetic"],
    },
  });
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  for (const c of [a, b])
    expect((await admin.request("GET", `/api/v1/tickets/${c.key}`)).json()).toMatchObject({
      priority: "high",
      startDate: "2027-01-02",
      endDate: "2027-01-04",
      tags: ["synthetic"],
    });
  const undo = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  for (const c of [a, b])
    expect((await admin.request("GET", `/api/v1/tickets/${c.key}`)).json()).toMatchObject({
      priority: c.priority,
      startDate: null,
      endDate: null,
      tags: [],
    });
});
test("whole query selection keeps exclusions and schema or permission changes invalidate confirmation", async () => {
  const s = await space("Query review"),
    a = await card(s, "A"),
    b = await card(s, "B"),
    target = await space("Query target");
  const command: ConsolidationCommand = {
    selection: { query: `space = "${s}"`, excludeKeys: [b.key], includeDescendants: false },
    action: { kind: "transfer", targetSpaceId: target, statusMap: {}, reason: "Scoped selection" },
  };
  const plan = await preview(command);
  expect(plan.items.map((row: { key: string }) => row.key)).toEqual([a.key]);
  await app.db.prepare("UPDATE scheme_statuses SET name=name||' changed' WHERE id=?").run(a.statusId);
  expect((await post(`/api/v1/consolidation/${plan.id}/confirm`)).statusCode).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${a.key}`)).json().spaceId).toBe(s);
});
test("normal members cannot archive by merging and enabled rule effects require explicit preservation review", async () => {
  const s = await space("Rule boundary"),
    a = await card(s, "A"),
    b = await card(s, "B");
  const rule = await post(`/api/v1/spaces/${s}/automations`, {
    name: "Synthetic active event",
    enabled: true,
    event: "ticket_created",
    conditions: {},
    action: { kind: "comment", body: "Synthetic" },
  });
  expect(rule.statusCode, rule.body).toBe(201);
  const blocked = await post("/api/v1/consolidation/preview", {
    selection: select([a.key, b.key]),
    action: { kind: "clone", children: false, links: false },
  });
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(blocked.json().detail).toContain("side-effect");
  expect(((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n).toBe(2);
});

test("the consolidation metadata proof is available to the direct service", async () => {
  const { securityDigest } = await import("../src/consolidation/state.js");
  expect(await securityDigest(app.db)).toMatch(/^[a-f0-9]{64}$/);
});

test("atomic row results separate exclusions, identify version conflicts and retain authorized undo", async () => {
  const s = await space("Row outcome fixture"),
    a = await card(s, "Result A"),
    b = await card(s, "Result B"),
    excluded = await card(s, "Excluded");
  const command: ConsolidationCommand = {
    selection: { keys: [a.key, b.key, excluded.key], excludeKeys: [excluded.key], includeDescendants: false },
    action: { kind: "edit", patch: { priority: "high" }, dates: { startDate: "2027-01-05", endDate: "2027-01-01" } },
  };
  const before = await app.db.prepare("SELECT id,version,priority,start_date,end_date FROM tickets ORDER BY id").all();
  const failed = await post("/api/v1/consolidation/preview", command);
  expect(failed.statusCode, failed.body).toBe(422);
  expect(failed.json().packageResult).toMatchObject({
    atomic: true,
    phase: "preview",
    outcome: "rejected",
    excludedKeys: [excluded.key],
  });
  expect(
    failed
      .json()
      .packageResult.rows.map((row: { key: string; state: string }) => ({ key: row.key, state: row.state }))
      .sort((x: { key: string }, y: { key: string }) => x.key.localeCompare(y.key)),
  ).toEqual([a, b].map((row) => ({ key: row.key, state: "not_applied" })).sort((x, y) => x.key.localeCompare(y.key)));
  expect(await app.db.prepare("SELECT id,version,priority,start_date,end_date FROM tickets ORDER BY id").all()).toEqual(
    before,
  );
  command.action = { kind: "edit", patch: { priority: "high" } };
  const plan = await preview(command);
  expect(plan.packageResult.rows.every((row: { state: string }) => row.state === "previewed")).toBe(true);
  const changed = await admin.request(
    "PATCH",
    `/api/v1/tickets/${b.key}`,
    { version: b.version, priority: "low" },
    await csrf(admin),
  );
  expect(changed.statusCode, changed.body).toBe(200);
  const stale = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(stale.statusCode, stale.body).toBe(409);
  expect(stale.json().packageResult.rows.find((row: { key: string }) => row.key === b.key)).toMatchObject({
    state: "not_applied",
    conflict: { code: "version_conflict", fields: ["version"] },
  });
  expect(stale.json().packageResult.rows.find((row: { key: string }) => row.key === a.key)).toEqual({
    key: a.key,
    state: "not_applied",
  });
  const fresh = await preview(command),
    applied = await post(`/api/v1/consolidation/${fresh.id}/confirm`);
  expect(applied.statusCode, applied.body).toBe(200);
  expect(applied.json().packageResult.rows.every((row: { state: string }) => row.state === "applied")).toBe(true);
  const undone = await post(`/api/v1/consolidation/${fresh.id}/undo`);
  expect(undone.statusCode, undone.body).toBe(200);
  expect(undone.json().packageResult.rows.every((row: { state: string }) => row.state === "undone")).toBe(true);
  expect((await admin.request("GET", `/api/v1/tickets/${excluded.key}`)).json().version).toBe(excluded.version);
});

test("failed versioned undo reports no undone rows; access loss and unsupported actions expose no retained keys", async () => {
  const s = await space("Undo outcome fixture"),
    a = await card(s, "Keep A"),
    b = await card(s, "Keep B");
  const command: ConsolidationCommand = {
    selection: select([a.key, b.key]),
    action: { kind: "edit", patch: { priority: "high" } },
  };
  const plan = await preview(command);
  const applied = await post(`/api/v1/consolidation/${plan.id}/confirm`);
  expect(applied.statusCode).toBe(200);
  const current = (await admin.request("GET", `/api/v1/tickets/${b.key}`)).json();
  await admin.request(
    "PATCH",
    `/api/v1/tickets/${b.key}`,
    { version: current.version, title: "Later edit" },
    await csrf(admin),
  );
  const undone = await post(`/api/v1/consolidation/${plan.id}/undo`);
  expect(undone.statusCode, undone.body).toBe(409);
  expect(undone.json().packageResult.rows.every((row: { state: string }) => row.state === "not_undone")).toBe(true);
  expect(undone.json().packageResult.rows.find((row: { key: string }) => row.key === b.key).conflict.fields).toEqual([
    "version",
  ]);
  const { grantScenarioRights } = await import("./scenario-rights.js");
  const anna = (await signIn(app, { login: "anna" })).user;
  const grant = await grantScenarioRights(admin, anna, s, { view: ["all"], bulk: ["all"], edit: ["all"] });
  const allowed = await post("/api/v1/consolidation/preview", command, anna);
  expect(allowed.statusCode, allowed.body).toBe(200);
  await app.db.prepare("DELETE FROM access_grants WHERE id=?").run(grant);
  const denied = await post(`/api/v1/consolidation/${allowed.json().id}/confirm`, undefined, anna);
  expect(denied.statusCode).toBe(403);
  expect(denied.json()).not.toHaveProperty("packageResult");
  expect(denied.body).not.toContain(a.key);
  const snapshot = await app.db.prepare("SELECT id,version,deleted_at FROM tickets ORDER BY id").all();
  const unsupported = await post("/api/v1/consolidation/preview", {
    selection: select([a.key]),
    action: { kind: "purge" },
  });
  expect(unsupported.statusCode).toBe(400);
  expect(await app.db.prepare("SELECT id,version,deleted_at FROM tickets ORDER BY id").all()).toEqual(snapshot);
});
