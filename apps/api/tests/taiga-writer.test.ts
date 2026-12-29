import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { writeTaiga } from "../src/import/taiga-writer.js";
import { resolveTicketPrefix } from "../src/tickets/key-prefix.js";
import type { ImportEntry, TaigaImport, TaigaTicket } from "../src/import/model.js";

let db: Database;
beforeEach(async () => {
  db = openDatabase(":memory:");
  await migrate(db);
});
afterEach(async () => await db.close());
const ticket = (sourceKey = "taiga:1"): TaigaTicket => ({
  sourceKey,
  project: "General",
  ref: 1,
  legacyNumber: "General #1",
  aliases: ["General #1"],
  spaceSlug: "production",
  typeKey: "task",
  title: "Imported",
  description: "Body",
  statusName: "Creation",
  tags: ["tag"],
  assigneeKeys: ["person:1"],
  watcherKeys: [],
  createdByKey: "person:1",
  createdAt: 100,
  updatedAt: 300,
  historyIncomplete: false,
  comments: [{ sourceKey: `${sourceKey}:comment`, authorKey: "person:1", body: "Hello", createdAt: 150 }],
  history: [
    {
      sourceKey: `${sourceKey}:status`,
      actorKey: "person:1",
      at: 200,
      field: "status",
      from: "Backlog",
      to: "Creation",
    },
  ],
});
const data = (tickets = [ticket()]): TaigaImport => ({
  people: [{ sourceKey: "person:1", name: "Past Person", email: "past@example.test" }],
  tickets,
  relations: [],
  attachments: [],
});
const run = async (input: TaigaImport) => {
  const report: ImportEntry[] = [];
  const ids = await writeTaiga(db, input, (entry) => report.push(entry));
  return { report, ids };
};

test("a new installation uses TASK and existing installations continue their series without rewriting old keys", async () => {
  expect(await resolveTicketPrefix(db)).toBe("TASK");
  await run(data());
  expect(await db.prepare("SELECT key FROM tickets").get()).toMatchObject({ key: "TASK-1" });
  await writeTaiga(db, data([ticket("taiga:2")]), () => {}, { keyPrefix: "APP9" });
  expect(await resolveTicketPrefix(db)).toBe("APP9");
  await run(data([ticket("taiga:3")]));
  expect(await db.prepare("SELECT key FROM tickets ORDER BY number").all()).toEqual([
    { key: "TASK-1" },
    { key: "APP9-2" },
    { key: "APP9-3" },
  ]);
  await expect(resolveTicketPrefix(db, "invalid!")).rejects.toThrow("Invalid ticket key prefix");
});

test("historical people, comments, status periods, aliases and timestamps survive repeated runs", async () => {
  const first = await run(data());
  expect(first.ids.size).toBe(1);
  const id = first.ids.get("taiga:1");
  expect(
    await db
      .prepare("SELECT created_at, updated_at, status_changed_at, legacy_number FROM tickets WHERE id = ?")
      .get(id),
  ).toEqual({ created_at: 100, updated_at: 300, status_changed_at: 200, legacy_number: "General #1" });
  expect(await db.prepare("SELECT created_at, body FROM ticket_comments").get()).toEqual({
    created_at: 150,
    body: "Hello",
  });
  expect(
    (
      (await db.prepare("SELECT deactivated_at, yourspace_subject FROM users").get()) as {
        deactivated_at: number;
        yourspace_subject: null;
      }
    ).deactivated_at,
  ).toBeGreaterThan(0);
  expect(await db.prepare("SELECT alias FROM import_ticket_aliases").get()).toEqual({ alias: "General #1" });
  expect(await db.prepare("SELECT number FROM ticket_numbers WHERE ticket_id = ?").get(id)).toEqual({ number: "1" });
  const counts = await db
    .prepare("SELECT (SELECT count(*) FROM ticket_history) h, (SELECT count(*) FROM ticket_comments) c")
    .get();
  await run(data());
  expect(
    await db.prepare("SELECT (SELECT count(*) FROM ticket_history) h, (SELECT count(*) FROM ticket_comments) c").get(),
  ).toEqual(counts);
});

test("source updates apply once and preserve subsequent local edits", async () => {
  const id = (await run(data())).ids.get("taiga:1");
  const updated = ticket();
  updated.title = "Updated source";
  expect(
    (await run(data([updated]))).report.some((entry) => entry.kind === "ticket" && entry.state === "updated"),
  ).toBe(true);
  expect(await db.prepare("SELECT title, version FROM tickets WHERE id = ?").get(id)).toEqual({
    title: "Updated source",
    version: 2,
  });
  await db.prepare("UPDATE tickets SET title = 'Local', version = version + 1 WHERE id = ?").run(id);
  updated.title = "Later source";
  expect((await run(data([updated]))).report.some((entry) => entry.kind === "ticket" && entry.state === "loss")).toBe(
    true,
  );
  expect(await db.prepare("SELECT title FROM tickets WHERE id = ?").get(id)).toEqual({ title: "Local" });
});

test("hierarchy uses closure and flow numbering while cycles are reported", async () => {
  const input = data([ticket("p"), ticket("c")]);
  input.relations = [
    { sourceKey: "parent", fromKey: "p", toKey: "c", kind: "parent" },
    { sourceKey: "cycle", fromKey: "c", toKey: "p", kind: "parent" },
  ];
  const result = await run(input);
  expect(
    await db
      .prepare("SELECT depth FROM ticket_closure WHERE ancestor_id = ? AND descendant_id = ?")
      .get(result.ids.get("p"), result.ids.get("c")),
  ).toEqual({ depth: 1 });
  expect(await db.prepare("SELECT number FROM ticket_numbers WHERE ticket_id = ?").get(result.ids.get("c"))).toEqual({
    number: "1.1",
  });
  expect(result.report.some((entry) => entry.sourceKey === "cycle" && entry.state === "loss")).toBe(true);
});

test("a failed transaction emits no success reports and leaves no partial people or tickets", async () => {
  const input = data([ticket(), ticket("second")]);
  input.tickets[1]!.comments[0]!.createdAt = Number.NaN;
  const reports: ImportEntry[] = [];
  await expect(async () => await writeTaiga(db, input, (entry) => reports.push(entry))).rejects.toThrow();
  expect(await db.prepare("SELECT count(*) n FROM tickets").get()).toEqual({ n: 0 });
  expect(await db.prepare("SELECT count(*) n FROM users").get()).toEqual({ n: 0 });
  expect(reports).toEqual([]);
});

test("unknown effective workflow status skips ticket with a loss report", async () => {
  const invalid = ticket();
  invalid.statusName = "Unmapped source status";
  const result = await run(data([invalid]));
  expect(result.ids.size).toBe(0);
  expect(result.report.some((entry) => entry.kind === "ticket" && entry.state === "loss")).toBe(true);
  expect(await db.prepare("SELECT count(*) n FROM tickets").get()).toEqual({ n: 0 });
});

test("catalog people are reused only by explicit mapping and never modified", async () => {
  await db
    .prepare(
      "INSERT INTO users (id, name, role, locale, is_test, catalog_match, created_at, updated_at) VALUES ('catalog-person', 'Catalog Person', 'member', 'ru', 0, 'subject', 1, 1)",
    )
    .run();
  const ids = await writeTaiga(db, data(), () => {}, { peopleMap: { "person:1": "catalog-person" } });
  expect(ids.size).toBe(1);
  expect(await db.prepare("SELECT count(*) n FROM users").get()).toEqual({ n: 1 });
  expect(await db.prepare("SELECT name, deactivated_at FROM users").get()).toEqual({
    name: "Catalog Person",
    deactivated_at: null,
  });
});

test("source updates without status history preserve age unless the current status changes", async () => {
  const first = ticket();
  const id = (await run(data([first]))).ids.get(first.sourceKey);
  const next = { ...first, title: "Description-only source update", updatedAt: 400, history: [] };
  await run(data([next]));
  expect(await db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(id)).toEqual({ at: 200 });
  next.statusName = "To Do";
  next.updatedAt = 500;
  await run(data([next]));
  expect(await db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(id)).toEqual({ at: 500 });
});

test("partial stale status history cannot backdate the effective current status", async () => {
  const first = ticket();
  const id = (await run(data([first]))).ids.get(first.sourceKey);
  const next = { ...first, statusName: "To Do", updatedAt: 500, historyIncomplete: true };
  await run(data([next]));
  expect(await db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(id)).toEqual({ at: 500 });
  next.title = "Subsequent content-only update with the same stale history";
  next.updatedAt = 600;
  await run(data([next]));
  expect(await db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(id)).toEqual({ at: 500 });
  const fresh = { ...ticket("taiga:stale"), statusName: "To Do", updatedAt: 700, historyIncomplete: true };
  const freshId = (await run(data([fresh]))).ids.get(fresh.sourceKey);
  expect(await db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(freshId)).toEqual({
    at: 700,
  });
});
