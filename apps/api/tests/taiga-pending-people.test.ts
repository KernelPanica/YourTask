import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyBaseLogger } from "fastify";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { CatalogSync } from "../src/catalog/sync.js";
import { writeTaiga, type TaigaWriterOptions } from "../src/import/taiga-writer.js";
import type { TaigaImport } from "../src/import/model.js";
import { FakeCatalog } from "./helpers.js";
let db: Database;
let catalog: FakeCatalog;
const input: TaigaImport = {
  people: [{ sourceKey: "p", name: "Historical", email: "same@example.test" }],
  tickets: [
    {
      sourceKey: "t",
      project: "General",
      ref: 1,
      legacyNumber: "General #1",
      aliases: [],
      spaceSlug: "production",
      typeKey: "task",
      title: "Pending work",
      description: "",
      statusName: "Creation",
      tags: [],
      assigneeKeys: ["p"],
      watcherKeys: [],
      createdByKey: "p",
      createdAt: 1,
      updatedAt: 1,
      historyIncomplete: false,
      comments: [],
      history: [],
    },
  ],
  relations: [],
  attachments: [],
};
const sync = () =>
  new CatalogSync({
    db,
    catalog,
    logger: { info() {}, error() {} } as unknown as FastifyBaseLogger,
    superadminEmails: [],
    revokeSessions: () => 0,
  });
const write = async (options: TaigaWriterOptions = {}) => await writeTaiga(db, input, () => {}, options);
const person = async () =>
  (await db
    .prepare(
      "SELECT * FROM users WHERE id = (SELECT target_id FROM import_records WHERE kind = 'person' AND source_key = 'p')",
    )
    .get()) as { id: string; yourspace_subject: string | null; deactivated_at: number | null };
const assignments = async () => await db.prepare("SELECT user_id FROM ticket_people WHERE role = 'assignee'").all();
beforeEach(async () => {
  db = openDatabase(":memory:");
  await migrate(db);
  catalog = new FakeCatalog();
});
afterEach(async () => await db.close());
test("pending assignments survive catalog events, refresh, resync and process restart until first activation", async () => {
  const grants = await db.prepare("SELECT * FROM access_grants").all();
  await write({ spacePeopleMap: { p: "space-id" }, pendingSpacePeople: ["p"] });
  const original = await person();
  expect(original.yourspace_subject).toBe("space-id");
  expect(original.deactivated_at).not.toBeNull();
  catalog.put({ id: "space-id", active: false, contactEmail: "same@example.test" });
  const first = sync();
  await first.sync();
  await first.refresh("space-id");
  await first.resync();
  await sync().sync();
  expect(await assignments()).toEqual([{ user_id: original.id }]);
  expect((await person()).deactivated_at).not.toBeNull();
  await write({ spacePeopleMap: { p: "space-id" }, pendingSpacePeople: ["p"] });
  expect((await person()).id).toBe(original.id);
  expect(await db.prepare("SELECT * FROM access_grants").all()).toEqual(grants);
  catalog.put({ id: "space-id", active: true });
  await first.sync();
  expect((await person()).deactivated_at).toBeNull();
  expect(await assignments()).toHaveLength(1);
  // Replaying the migration after activation must never restore the pending exemption.
  await write({ spacePeopleMap: { p: "space-id" }, pendingSpacePeople: ["p"] });
  catalog.put({ id: "space-id", active: false });
  await first.sync();
  expect(await assignments()).toHaveLength(0);
  expect((await person()).deactivated_at).not.toBeNull();
});
test("unmatched historical identities are never automatically linked by email", async () => {
  await write();
  const original = await person();
  catalog.put({ id: "unreviewed", contactEmail: "same@example.test" });
  await sync().sync();
  expect(await person()).toMatchObject({ id: original.id, yourspace_subject: null });
  expect(await assignments()).toEqual([{ user_id: original.id }]);
  expect(await db.prepare("SELECT id FROM users WHERE yourspace_subject = 'unreviewed'").get()).not.toEqual({
    id: original.id,
  });
});
test("approved paired maps bind a local person and reject conflicting identities", async () => {
  await db
    .prepare(
      "INSERT INTO users (id,name,role,locale,is_test,catalog_match,created_at,updated_at) VALUES ('local','Existing','member','ru',0,'unresolved',1,1)",
    )
    .run();
  await write({ peopleMap: { p: "local" }, spacePeopleMap: { p: "approved" } });
  expect(await person()).toMatchObject({ id: "local", yourspace_subject: "approved", deactivated_at: null });
  await expect(async () => await write({ peopleMap: { p: "local" }, spacePeopleMap: { p: "other" } })).rejects.toThrow(
    /Conflicting/,
  );
  await expect(async () => await write({ peopleMap: { p: "different" } })).rejects.toThrow(/mapping changed/);
});
test("subject reuse preserves an existing target and rejects inconsistent explicit pairs atomically", async () => {
  await db
    .prepare(
      "INSERT INTO users (id,yourspace_subject,name,role,locale,is_test,catalog_match,created_at,updated_at) VALUES ('existing','known','Existing','member','ru',0,'subject',1,1), ('other',NULL,'Other','member','ru',0,'unresolved',1,1)",
    )
    .run();
  await expect(async () => await write({ peopleMap: { p: "other" }, spacePeopleMap: { p: "known" } })).rejects.toThrow(
    /Conflicting/,
  );
  expect(await db.prepare("SELECT * FROM import_records").all()).toHaveLength(0);
  await write({ spacePeopleMap: { p: "known" } });
  expect((await person()).id).toBe("existing");
  expect((await person()).deactivated_at).toBeNull();
});

test("an explicitly bound inactive local identity retains imported assignments while pending", async () => {
  await db
    .prepare(
      "INSERT INTO users (id,name,role,locale,is_test,catalog_match,deactivated_at,created_at,updated_at) VALUES ('pending-local','Existing','member','ru',0,'unresolved',1,1,1)",
    )
    .run();
  await write({ peopleMap: { p: "pending-local" }, spacePeopleMap: { p: "space-pending" }, pendingSpacePeople: ["p"] });
  catalog.put({ id: "space-pending", active: false });
  await sync().sync();
  expect(await person()).toMatchObject({ id: "pending-local", yourspace_subject: "space-pending" });
  expect(await assignments()).toEqual([{ user_id: "pending-local" }]);
});

test("adding only a subject cannot silently bind a previously imported historical identity", async () => {
  await write();
  await expect(async () => await write({ spacePeopleMap: { p: "unconfirmed" } })).rejects.toThrow(/Conflicting/);
  expect((await person()).yourspace_subject).toBeNull();
  await write({ peopleMap: { p: (await person()).id }, spacePeopleMap: { p: "confirmed" } });
  expect((await person()).yourspace_subject).toBe("confirmed");
});

test("explicit pending review survives the catalog-before-import race without exempting ordinary deactivation", async () => {
  catalog.put({ id: "synced-first", active: false });
  await sync().sync();
  await write({ spacePeopleMap: { p: "synced-first" }, pendingSpacePeople: ["p"] });
  await sync().sync();
  expect(await assignments()).toEqual([{ user_id: (await person()).id }]);
});
test("ordinary inactive subject reuse is not implicitly pending", async () => {
  catalog.put({ id: "ordinary-inactive", active: false });
  await sync().sync();
  await write({ spacePeopleMap: { p: "ordinary-inactive" } });
  await sync().sync();
  expect(await assignments()).toHaveLength(0);
});
test("an active local identity bound to a reviewed pending Space account is disabled until activation", async () => {
  await db
    .prepare(
      "INSERT INTO users (id,name,role,locale,is_test,catalog_match,created_at,updated_at) VALUES ('active-local','Existing','member','ru',0,'unresolved',1,1)",
    )
    .run();
  await write({ peopleMap: { p: "active-local" }, spacePeopleMap: { p: "new-space" }, pendingSpacePeople: ["p"] });
  catalog.put({ id: "new-space", active: false });
  await sync().sync();
  expect((await person()).deactivated_at).not.toBeNull();
  expect(await assignments()).toEqual([{ user_id: "active-local" }]);
});

test("first sync keeps assigned work for an existing Space member without a local Task row", async () => {
  await write({ spacePeopleMap: { p: "space-only" } });
  catalog.put({ id: "space-only", active: true });
  await sync().sync();
  expect((await person()).deactivated_at).toBeNull();
  expect(await assignments()).toEqual([{ user_id: (await person()).id }]);
  catalog.put({ id: "space-only", active: false });
  await sync().sync();
  expect(await assignments()).toHaveLength(0);
});
