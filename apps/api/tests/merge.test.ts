import { makeReader } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function send(method: string, url: string, body?: unknown) {
  const response = await admin.request(method, url, body, method === "GET" ? {} : await csrf(admin));
  return { status: response.statusCode, body: response.json() };
}
async function create(title: string, parentKey?: string): Promise<Ticket> {
  const spaces = (await send("GET", "/api/v1/spaces")).body.items;
  const types = (await send("GET", "/api/v1/ticket-types")).body.items;
  const result = await send("POST", "/api/v1/tickets", {
    spaceId: spaces.find((s: { slug: string }) => s.slug === "production").id,
    typeId: types.find((t: { key: string }) => t.key === "task").id,
    title,
    ...(parentKey ? { parentKey } : {}),
  });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body;
}
async function fresh(ticket: Ticket): Promise<Ticket> {
  return (await send("GET", `/api/v1/tickets/${ticket.key}`)).body;
}

test("merge transfers mutable data, retains immutable journals and legacy numbers, redirects old keys, and replays once", async () => {
  const master = await create("Master");
  const source = await create("Duplicate");
  const external = await create("Other");
  const child = await create("Child", source.key);
  const anna = (await app.db.prepare("SELECT id FROM users WHERE email LIKE 'anna@%' LIMIT 1").get()) as { id: string };
  await app.db.prepare("UPDATE tickets SET legacy_number = 'General #57' WHERE id = ?").run(source.id);
  await app.db
    .prepare("INSERT INTO ticket_people (ticket_id,user_id,role) VALUES (?,?,'watcher')")
    .run(source.id, anna.id);
  const comment = await send("POST", `/api/v1/tickets/${source.key}/comments`, { body: "Keep this comment" });
  expect(comment.status).toBe(201);
  await app.db
    .prepare("INSERT INTO ticket_links (id,type_id,from_id,to_id,created_at) VALUES ('merge-link','link-blocks',?,?,1)")
    .run(source.id, external.id);
  await app.db
    .prepare(
      "INSERT INTO attachments (id,ticket_id,name,kind,mime,size,sha256,storage_key,created_at) VALUES ('merge-file',?,'test.txt','txt','text/plain',3,'abc','fake',1)",
    )
    .run(source.id);
  await app.db
    .prepare(
      "INSERT INTO ticket_web_links (id,ticket_id,kind,url,position,created_at) VALUES ('merge-web',?,'web','https://example.org',0,1)",
    )
    .run(source.id);
  const historyBefore = await app.db
    .prepare("SELECT * FROM ticket_history WHERE ticket_id = ? ORDER BY id")
    .all(source.id);
  const input = {
    version: (await fresh(master)).version,
    requestId: "merge-once",
    duplicates: [{ key: source.key, version: (await fresh(source)).version }],
  };
  const merged = await send("POST", `/api/v1/tickets/${master.key}/merge`, input);
  expect(merged.status, JSON.stringify(merged.body)).toBe(200);
  expect(merged.body.legacyNumber).toContain("General #57");
  expect((await fresh(source)).key).toBe(master.key);
  expect((await fresh(child)).relations.parents).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: master.key })]),
  );
  for (const [table, id] of [
    ["attachments", "merge-file"],
    ["ticket_web_links", "merge-web"],
    ["ticket_comments", comment.body.id],
  ]) {
    expect(await app.db.prepare(`SELECT ticket_id FROM ${table} WHERE id = ?`).get(id)).toEqual({
      ticket_id: master.id,
    });
  }
  expect(
    await app.db.prepare("SELECT ticket_id FROM ticket_people WHERE user_id = ? AND role = 'watcher'").all(anna.id),
  ).toContainEqual({ ticket_id: master.id });
  expect(await app.db.prepare("SELECT from_id,to_id FROM ticket_links WHERE id = 'merge-link'").get()).toEqual({
    from_id: master.id,
    to_id: external.id,
  });
  expect(await app.db.prepare("SELECT outcome FROM tickets WHERE id = ?").get(source.id)).toEqual({
    outcome: "duplicate",
  });
  expect(
    (await app.db.prepare("SELECT * FROM ticket_history WHERE ticket_id = ? ORDER BY id").all(source.id)).slice(
      0,
      historyBefore.length,
    ),
  ).toEqual(historyBefore);
  for (const q of ['legacyNumber = "General #57"', `key = "${source.key}"`, "General #57"]) {
    const found = await send("GET", `/api/v1/search?q=${encodeURIComponent(q)}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.items.map((t: { key: string }) => t.key)).toContain(master.key);
    expect(found.body.items.map((t: { key: string }) => t.key)).not.toContain(source.key);
  }
  const history = (await send("GET", `/api/v1/tickets/${master.key}/history`)).body.items;
  for (const entry of historyBefore as { id: number }[])
    expect(history.some((h: { id: number }) => h.id === entry.id)).toBe(true);
  await expect(
    app.db.prepare("UPDATE ticket_history SET field = 'edited' WHERE ticket_id = ?").run(source.id),
  ).rejects.toMatchObject(
    app.db.dialect === "postgres" ? { code: "P0001" } : { message: expect.stringMatching(/append-only/) },
  );
  const replay = await send("POST", `/api/v1/tickets/${master.key}/merge`, input);
  expect(replay.status).toBe(200);
  expect(replay.body.version).toBe(merged.body.version);
  const changed = await send("POST", `/api/v1/tickets/${master.key}/merge`, { ...input, version: input.version + 1 });
  expect(changed.status).toBe(409);
});

test("bulk merge stale member rolls back all changes; ancestor merges are rejected", async () => {
  const master = await create("Master");
  const a = await create("A");
  const b = await create("B");
  const result = await send("POST", `/api/v1/tickets/${master.key}/merge`, {
    version: master.version,
    requestId: "stale",
    duplicates: [
      { key: a.key, version: a.version },
      { key: b.key, version: b.version + 1 },
    ],
  });
  expect(result.status).toBe(409);
  expect((await fresh(a)).key).toBe(a.key);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_redirects").get()).toEqual({ n: 0 });
  const child = await create("child", master.key);
  const cycle = await send("POST", `/api/v1/tickets/${master.key}/merge`, {
    version: (await fresh(master)).version,
    requestId: "cycle",
    duplicates: [{ key: child.key, version: child.version }],
  });
  expect(cycle.status).toBe(422);
});

test("bulk and archive administration are enforced and replay rechecks master rights", async () => {
  const master = await create("Master");
  const a = await create("A");
  const b = await create("B");
  const anna = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, anna, master.spaceId);
  const person = (await app.db.prepare("SELECT id FROM users WHERE email LIKE 'anna@%' LIMIT 1").get()) as {
    id: string;
  };
  await app.db
    .prepare(
      "INSERT INTO access_profiles (id,key,name,rights,created_at,updated_at) VALUES ('merge-no-bulk','merge-no-bulk','Merge editor',?,1,1)",
    )
    .run(JSON.stringify({ view: ["all"], edit: ["all"], status: ["all"], move: ["all"] }));
  await app.db
    .prepare(
      "INSERT INTO access_grants (id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES ('merge-grant','person',?,?,'merge-no-bulk',1)",
    )
    .run(person.id, master.spaceId);
  const input = {
    version: master.version,
    requestId: "rights",
    duplicates: [
      { key: a.key, version: a.version },
      { key: b.key, version: b.version },
    ],
  };
  const refused = await anna.request("POST", `/api/v1/tickets/${master.key}/merge`, input, await csrf(anna));
  expect(refused.statusCode).toBe(403);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_redirects").get()).toEqual({ n: 0 });
  const single = { ...input, duplicates: [input.duplicates[0]] };
  expect((await anna.request("POST", `/api/v1/tickets/${master.key}/merge`, single, await csrf(anna))).statusCode).toBe(
    403,
  );
  await app.db.prepare("UPDATE access_grants SET profile_id='profile-space-admin' WHERE id='merge-grant'").run();
  expect((await anna.request("POST", `/api/v1/tickets/${master.key}/merge`, single, await csrf(anna))).statusCode).toBe(
    200,
  );
  await app.db.prepare("DELETE FROM access_grants WHERE id = 'merge-grant'").run();
  expect((await anna.request("POST", `/api/v1/tickets/${master.key}/merge`, single, await csrf(anna))).statusCode).toBe(
    403,
  );
});

test("a late database failure rolls back transfers, journals, relations and retry record", async () => {
  const master = await create("Master");
  const source = await create("Source");
  const child = await create("Child", source.key);
  await send("POST", `/api/v1/tickets/${source.key}/comments`, { body: "Must remain on source" });
  const before = await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  await app.db.exec(
    app.db.dialect === "postgres"
      ? `CREATE FUNCTION merge_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated storage failure'; END; $$;
         CREATE TRIGGER merge_failure BEFORE INSERT ON ticket_redirects FOR EACH ROW EXECUTE FUNCTION merge_failure()`
      : "CREATE TRIGGER merge_failure BEFORE INSERT ON ticket_redirects BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END",
  );
  const result = await send("POST", `/api/v1/tickets/${master.key}/merge`, {
    version: (await fresh(master)).version,
    requestId: "failure",
    duplicates: [{ key: source.key, version: (await fresh(source)).version }],
  });
  expect(result.status).toBe(500);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(before);
  expect(
    await app.db.prepare("SELECT ticket_id FROM ticket_comments WHERE body = 'Must remain on source'").get(),
  ).toEqual({
    ticket_id: source.id,
  });
  expect((await fresh(child)).relations.parents).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: source.key })]),
  );
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id = 'failure'").get(),
  ).toEqual({
    n: 0,
  });
  expect((await fresh(source)).key).toBe(source.key);
});

test("bulk clone is atomic, versioned, idempotent and always requires bulk rights", async () => {
  const a = await create("Bulk A");
  const b = await create("Bulk B");
  const input = {
    tickets: [
      { key: a.key, version: a.version },
      { key: b.key, version: b.version },
    ],
    requestId: "bulk-clone",
  };
  const before = await app.db.prepare("SELECT count(*) AS n FROM tickets").get();
  const stale = await send("POST", "/api/v1/tickets/bulk/clone", {
    ...input,
    tickets: [input.tickets[0], { key: b.key, version: b.version + 1 }],
  });
  expect(stale.status).toBe(409);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual(before);
  const cloned = await send("POST", "/api/v1/tickets/bulk/clone", input);
  expect(cloned.status, JSON.stringify(cloned.body)).toBe(200);
  expect(cloned.body.items).toHaveLength(2);
  expect(cloned.body.items.map((t: Ticket) => t.title)).toEqual([a.title, b.title]);
  const replay = await send("POST", "/api/v1/tickets/bulk/clone", input);
  expect(replay.status).toBe(200);
  expect(replay.body.items.map((t: Ticket) => t.key)).toEqual(cloned.body.items.map((t: Ticket) => t.key));
  expect((await send("POST", "/api/v1/tickets/bulk/clone", { ...input, links: true })).status).toBe(409);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect(
    (
      await anna.request(
        "POST",
        "/api/v1/tickets/bulk/clone",
        { ...input, tickets: [input.tickets[0]], requestId: "unauthorized" },
        await csrf(anna),
      )
    ).statusCode,
  ).toBe(403);
});

test("bulk clone rolls back an earlier clone when a later graph fails validation", async () => {
  const a = await create("First");
  const b = await create("Later");
  await app.db.exec(
    app.db.dialect === "postgres"
      ? `CREATE FUNCTION fail_second_clone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated late clone failure'; END; $$;
         CREATE TRIGGER fail_second_clone BEFORE INSERT ON tickets FOR EACH ROW WHEN (new.title = 'Later') EXECUTE FUNCTION fail_second_clone()`
      : "CREATE TRIGGER fail_second_clone BEFORE INSERT ON tickets WHEN new.title = 'Later' BEGIN SELECT RAISE(ABORT, 'simulated late clone failure'); END",
  );
  const before = await app.db.prepare("SELECT count(*) AS n FROM tickets").get();
  const operations = await app.db.prepare("SELECT count(*) AS n FROM ticket_operations").get();
  const result = await send("POST", "/api/v1/tickets/bulk/clone", {
    tickets: [
      { key: a.key, version: a.version },
      { key: b.key, version: b.version },
    ],
    requestId: "rollback-clone",
  });
  expect(result.status).toBe(500);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual(before);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_operations").get()).toEqual(operations);
});

test.each(["clone", "bulk clone"])("%s replay survives source edits and a later merge", async (operation) => {
  const source = await create("Original source");
  const master = await create("Later master");
  const sources = operation === "clone" ? [source] : [source, await create("Second source")];
  const url = operation === "clone" ? `/api/v1/tickets/${source.key}/clone` : "/api/v1/tickets/bulk/clone";
  const input =
    operation === "clone"
      ? { version: source.version, requestId: "lost-clone-result" }
      : { tickets: sources.map(({ key, version }) => ({ key, version })), requestId: "lost-clone-result" };
  const result = await send("POST", url, input);
  expect(result.status).toBe(200);
  await app.db.prepare("UPDATE tickets SET version = version + 1 WHERE id = ?").run(source.id);
  const editedReplay = await send("POST", url, input);
  expect(editedReplay.status).toBe(200);
  expect(editedReplay.body).toEqual(result.body);
  const merged = await send("POST", `/api/v1/tickets/${master.key}/merge`, {
    version: (await fresh(master)).version,
    requestId: "later-source-merge",
    duplicates: await Promise.all(
      sources.map(async (ticket) => ({ key: ticket.key, version: (await fresh(ticket)).version })),
    ),
  });
  expect(merged.status, JSON.stringify(merged.body)).toBe(200);
  const before = await app.db.prepare("SELECT count(*) AS n FROM tickets").get();
  const replay = await send("POST", url, input);
  expect(replay.status, JSON.stringify(replay.body)).toBe(200);
  if (operation === "clone") expect(replay.body.key).toBe(result.body.key);
  else
    expect(replay.body.items.map((ticket: Ticket) => ticket.key)).toEqual(
      result.body.items.map((ticket: Ticket) => ticket.key),
    );
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual(before);
});

test("merge replay survives later edits and redirection of its master", async () => {
  const master = await create("First master");
  const duplicate = await create("Duplicate");
  const input = {
    version: master.version,
    requestId: "lost-merge-result",
    duplicates: [{ key: duplicate.key, version: duplicate.version }],
  };
  const result = await send("POST", `/api/v1/tickets/${master.key}/merge`, input);
  expect(result.status).toBe(200);
  await app.db.prepare("UPDATE tickets SET version = version + 1 WHERE id IN (?, ?)").run(master.id, duplicate.id);
  const edited = await send("POST", `/api/v1/tickets/${master.key}/merge`, input);
  expect(edited.status).toBe(200);
  expect(edited.body.version).toBe(result.body.version + 1);
  const survivor = await create("Final master");
  const later = await send("POST", `/api/v1/tickets/${survivor.key}/merge`, {
    version: survivor.version,
    requestId: "later-master-merge",
    duplicates: [{ key: master.key, version: edited.body.version }],
  });
  expect(later.status, JSON.stringify(later.body)).toBe(200);
  const replay = await send("POST", `/api/v1/tickets/${master.key}/merge`, input);
  expect(replay.status, JSON.stringify(replay.body)).toBe(200);
  expect(replay.body.key).toBe(survivor.key);
});

test.each(["clone", "bulk clone"])("%s request ids are scoped to the authenticated actor", async (operation) => {
  const source = await create("Shared source");
  const anna = (await signIn(app, { login: "anna" })).user;
  await app.db
    .prepare(
      "INSERT INTO access_grants (id,subject_kind,subject_id,space_id,profile_id,created_at) SELECT 'retry-actor-grant','person',id,?,'profile-space-admin',1 FROM users WHERE email LIKE 'anna@%'",
    )
    .run(source.spaceId);
  const url = operation === "clone" ? `/api/v1/tickets/${source.key}/clone` : "/api/v1/tickets/bulk/clone";
  const input =
    operation === "clone"
      ? { version: source.version, requestId: "same-id-different-actor" }
      : { tickets: [{ key: source.key, version: source.version }], requestId: "same-id-different-actor" };
  const first = await send("POST", url, input);
  expect(first.status).toBe(200);
  const second = await anna.request("POST", url, input, await csrf(anna));
  expect(second.statusCode, second.body).toBe(200);
  const result = second.json();
  if (operation === "clone") expect(result.key).not.toBe(first.body.key);
  else expect(result.items[0].key).not.toBe(first.body.items[0].key);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id = ?").get(input.requestId),
  ).toEqual({ n: 2 });
});

test("bulk status changes produce one notification per recipient with every selected ticket", async () => {
  const a = await create("Notify A");
  const b = await create("Notify B");
  const person = (await app.db.prepare("SELECT id FROM users WHERE email LIKE 'anna@%' LIMIT 1").get()) as {
    id: string;
  };
  for (const ticket of [a, b])
    await app.db
      .prepare("INSERT INTO ticket_people (ticket_id,user_id,role) VALUES (?,?,'watcher')")
      .run(ticket.id, person.id);
  const result = await send("POST", "/api/v1/tickets/bulk", {
    keys: [a.key, b.key],
    versions: { [a.key]: a.version, [b.key]: b.version },
    status: "To Do",
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  const anna = (await signIn(app, { login: "anna" })).user;
  const notifications = (await anna.request("GET", "/api/v1/notifications"))
    .json()
    .items.filter((n: { kind: string }) => n.kind === "status_changed");
  expect(notifications).toHaveLength(1);
  expect(notifications[0].batch).toBe(true);
  expect(notifications[0].tickets.map((t: { key: string }) => t.key).sort()).toEqual([a.key, b.key].sort());
});
