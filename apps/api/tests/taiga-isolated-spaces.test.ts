import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import type { ImportEntry, TaigaImport, TaigaOptions } from "../src/import/model.js";
import { normalizeTaiga } from "../src/import/taiga.js";
import { writeTaiga } from "../src/import/taiga-writer.js";

let db: Database;
beforeEach(async () => {
  db = openDatabase(":memory:");
  await migrate(db);
});
afterEach(async () => await db.close());

const config: TaigaOptions = {
  createSpaces: true,
  namespace: "isolated-fixture",
  projectMap: {
    Alpha: { spaceSlug: "taiga-alpha", spaceName: "Imported Alpha" },
    Beta: { spaceSlug: "taiga-beta" },
    Empty: { spaceSlug: "taiga-empty" },
  },
  statusMap: { Alpha: { Backlog: "Backlog" }, Beta: { Backlog: "Backlog" } },
};
function input() {
  return normalizeTaiga(
    ["Alpha", "Beta"].map((name) => ({
      name,
      slug: name.toLowerCase(),
      tasks: [{ ref: 1, subject: `${name} task`, status: "Backlog", created_date: "2026-01-01" }],
    })),
    config,
    () => {},
  );
}
const empty: TaigaImport = { people: [], tickets: [], relations: [], attachments: [] };

test("explicit projects get separate spaces without granting access; repeated imports retain identities", async () => {
  const grants = await db.prepare("SELECT * FROM access_grants ORDER BY id").all();
  const profiles = await db.prepare("SELECT * FROM access_profiles ORDER BY id").all();
  const entries: ImportEntry[] = [];
  const data = input();
  expect(data.tickets).toHaveLength(2);
  const first = await writeTaiga(db, data, (entry) => entries.push(entry), config);
  expect(first.size).toBe(2);
  const spaces = await db
    .prepare("SELECT id, slug, name, is_test FROM spaces WHERE slug LIKE 'taiga-%' ORDER BY slug")
    .all();
  expect(spaces).toEqual([
    { id: expect.any(String), slug: "taiga-alpha", name: "Imported Alpha", is_test: 0 },
    { id: expect.any(String), slug: "taiga-beta", name: "Beta", is_test: 0 },
    { id: expect.any(String), slug: "taiga-empty", name: "Empty", is_test: 0 },
  ]);
  expect(
    await db.prepare("SELECT s.slug FROM tickets t JOIN spaces s ON s.id = t.space_id ORDER BY s.slug").all(),
  ).toEqual([{ slug: "taiga-alpha" }, { slug: "taiga-beta" }]);
  expect(entries.filter((entry) => entry.kind === "project" && entry.state === "created")).toHaveLength(3);
  entries.length = 0;
  expect(await writeTaiga(db, data, (entry) => entries.push(entry), config)).toEqual(first);
  expect(
    await db.prepare("SELECT id, slug, name, is_test FROM spaces WHERE slug LIKE 'taiga-%' ORDER BY slug").all(),
  ).toEqual(spaces);
  expect(entries.filter((entry) => entry.kind === "project" && entry.state === "unchanged")).toHaveLength(3);
  expect(await db.prepare("SELECT * FROM access_grants ORDER BY id").all()).toEqual(grants);
  expect(await db.prepare("SELECT * FROM access_profiles ORDER BY id").all()).toEqual(profiles);
});

test("default mode does not create missing spaces", async () => {
  expect(await writeTaiga(db, input(), () => {})).toHaveProperty("size", 0);
  expect(await db.prepare("SELECT count(*) n FROM spaces WHERE slug LIKE 'taiga-%'").get()).toEqual({ n: 0 });
});

test("shared slugs, missing explicit mappings and mismatched normalized targets fail atomically", async () => {
  const data = input();
  await expect(async () => await writeTaiga(db, data, () => {}, { createSpaces: true })).rejects.toThrow(
    "explicit projectMap",
  );
  await expect(
    async () =>
      await writeTaiga(db, data, () => {}, {
        createSpaces: true,
        projectMap: { Alpha: { spaceSlug: "same" }, Beta: { spaceSlug: "same" } },
      }),
  ).rejects.toThrow("separate spaces");
  for (const projectMap of [
    { Alpha: { spaceSlug: "taiga-alpha" } },
    { Alpha: { spaceSlug: "another" }, Beta: { spaceSlug: "taiga-beta" } },
  ])
    await expect(async () => await writeTaiga(db, data, () => {}, { createSpaces: true, projectMap })).rejects.toThrow(
      "explicit matching",
    );
  expect(await db.prepare("SELECT count(*) n FROM import_records").get()).toEqual({ n: 0 });
  expect(await db.prepare("SELECT count(*) n FROM spaces WHERE slug LIKE 'taiga-%'").get()).toEqual({ n: 0 });
});

test("existing unrelated spaces are never adopted and partial creation rolls back without reports", async () => {
  const entries: ImportEntry[] = [];
  await expect(
    async () =>
      await writeTaiga(db, empty, (entry) => entries.push(entry), {
        createSpaces: true,
        projectMap: { Alpha: { spaceSlug: "taiga-alpha" }, Other: { spaceSlug: "production" } },
      }),
  ).rejects.toThrow("already in use");
  expect(entries).toEqual([]);
  expect(await db.prepare("SELECT count(*) n FROM spaces WHERE slug = 'taiga-alpha'").get()).toEqual({ n: 0 });
  expect(await db.prepare("SELECT count(*) n FROM import_records").get()).toEqual({ n: 0 });
});

test("changing a namespace, a project mapping or its deleted target cannot adopt an existing space", async () => {
  await writeTaiga(db, empty, () => {}, config);
  await expect(async () => await writeTaiga(db, empty, () => {}, { ...config, namespace: "another" })).rejects.toThrow(
    "already in use",
  );
  await expect(
    async () =>
      await writeTaiga(db, empty, () => {}, {
        ...config,
        projectMap: { Alpha: { spaceSlug: "renamed" } },
      }),
  ).rejects.toThrow("mapping changed");
  await db.prepare("UPDATE spaces SET slug = 'locally-renamed' WHERE slug = 'taiga-alpha'").run();
  await expect(async () => await writeTaiga(db, empty, () => {}, config)).rejects.toThrow("target unavailable");
});

test("switching an already imported ticket to isolated mode cannot move it", async () => {
  const data = input();
  for (const ticket of data.tickets) ticket.spaceSlug = "production";
  expect((await writeTaiga(db, data, () => {})).size).toBe(2);
  for (const ticket of data.tickets) ticket.spaceSlug = config.projectMap![ticket.project]!.spaceSlug;
  await expect(async () => await writeTaiga(db, data, () => {}, config)).rejects.toThrow(
    "cannot move an existing ticket",
  );
  expect(await db.prepare("SELECT count(*) n FROM spaces WHERE slug LIKE 'taiga-%'").get()).toEqual({ n: 0 });
});

test("same Taiga label can map to different workflows, bad status rolls back the isolated batch", async () => {
  const row = { subject: "Example", status: "Doing", created_date: "2026-01-01" };
  const data = normalizeTaiga(
    [{ name: "Alpha", tasks: [{ ...row, ref: 1 }], issues: [{ ...row, ref: 2 }] }],
    { ...config, statusByType: { Alpha: { task: { Doing: "Creation" }, bug: { Doing: "Implementation" } } } },
    () => {},
  );
  expect(data.tickets.map((t) => t.statusName)).toEqual(["Creation", "Implementation"]);
  data.tickets[1]!.statusName = "missing";
  await expect(async () => await writeTaiga(db, data, () => {}, config)).rejects.toThrow("workflow status");
  expect(await db.prepare("SELECT count(*) n FROM spaces WHERE slug LIKE 'taiga-%'").get()).toEqual({ n: 0 });
  expect(await db.prepare("SELECT count(*) n FROM import_records").get()).toEqual({ n: 0 });
});
