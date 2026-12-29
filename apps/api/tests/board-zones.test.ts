import { migrate, openDatabase } from "../src/db/index.js";
import { expect, test } from "vitest";
import { createRestartableTestFixture } from "./database-fixture.js";
import {
  DEFAULT_BOARD_PREFS,
  UNMAPPED_ZONE,
  boardLayout,
  starterZones,
  zoneKeyResolver,
  type BoardZone,
  type BoardZoneInput,
  type ZoneStatusList,
} from "@yourtask/contracts";
import {
  bindBoardZones,
  copyBoardZones,
  loadZoneStatusCatalog,
  upgradeZoneColumns,
  normalizeBoardZones,
} from "../src/boards/zones.js";

async function openBoardFixture() {
  const fixture = await createRestartableTestFixture();
  const db = openDatabase(":memory:", fixture.databaseUrl);
  return {
    db,
    close: async () => {
      try {
        await db.close();
      } finally {
        await fixture.close();
      }
    },
  };
}

test("templates retain split columns across different status IDs and space-only statuses on personal copies", () => {
  const task = { typeId: "t", typeName: "Task", statuses: ["Test", "Local"], statusIds: ["tt", "tl"] };
  const story = { typeId: "s", typeName: "Story", statuses: ["Test"], statusIds: ["st"] };
  const source = [task, story];
  const target = [
    { ...story, statusIds: ["st2"] },
    { ...task, statuses: ["Test"], statusIds: ["tt2"] },
  ];
  const zones = normalizeBoardZones([
    {
      id: "z",
      name: "Flow",
      parentId: null,
      statuses: ["Task only", "Story only", "Local"],
      bindings: [
        { label: "Task only", ids: ["tt"], groupLabel: "Test" },
        { label: "Story only", ids: ["st"], groupLabel: "Test" },
        { label: "Local", ids: ["tl"] },
      ],
    },
  ]);
  const shared = copyBoardZones(zones, source, target);
  expect(shared[0]!.bindings).toEqual([
    { label: "Task only", ids: ["tt2"], groupLabel: "Test" },
    { label: "Story only", ids: ["st2"], groupLabel: "Test" },
  ]);
  const personal = copyBoardZones(zones, source, target, true);
  const resolve = zoneKeyResolver(personal);
  expect(resolve("tl", "Renamed", "t")).toBe("Local");
  expect(resolve("tt", "Test", "t")).toBe("Task only");
  expect(resolve("st2", "Test", "s")).toBe("Story only");
  expect(bindBoardZones(personal, target, true, personal)).toEqual(personal);
  // A new HTTP request alone cannot make an unknown ID valid.
  expect(() => bindBoardZones(personal, target, true)).toThrow();
  expect(zones[0]?.bindings?.[0]?.ids).toEqual(["tt"]);
});

test("a failed column upgrade leaves the original layout intact and can be retried", async () => {
  const { db, close } = await openBoardFixture();
  try {
    await migrate(db);
    await db.prepare("DELETE FROM task_data_upgrades WHERE id IN ('board-columns-v1','board-columns-v2')").run();
    await db.prepare("INSERT INTO users(id,name,created_at,updated_at) VALUES('owner','Fixture',0,0)").run();
    const insert = db.prepare(
      "INSERT INTO boards(id,name,owner_id,query,zones,created_at,updated_at) VALUES(?,'Test','owner','',?,0,0)",
    );
    const original = JSON.stringify(starterZones());
    await insert.run("good", original);
    await insert.run("broken", "{}");
    await expect(migrate(db)).rejects.toThrow();
    expect(await db.prepare("SELECT zones FROM boards WHERE id='good'").get()).toEqual({ zones: original });
    expect(await db.prepare("SELECT id FROM task_data_upgrades WHERE id LIKE 'board-columns-%'").all()).toEqual([]);
    await db.prepare("UPDATE boards SET zones=? WHERE id='broken'").run(original);
    await migrate(db);
    const rows = (await db.prepare("SELECT zones FROM boards WHERE id IN ('good','broken')").all()) as {
      zones: string;
    }[];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(JSON.parse(row.zones).some((z: BoardZone) => z.bindings?.length)).toBe(true);
  } finally {
    await close();
  }
});

test.skipIf(!process.env.TEST_POSTGRES_SUITE_URL)(
  "two PostgreSQL workers can start on the same legacy schema",
  async () => {
    const fixture = await createRestartableTestFixture();
    const first = openDatabase(":memory:", fixture.databaseUrl);
    const second = openDatabase(":memory:", fixture.databaseUrl);
    try {
      await Promise.all([migrate(first), migrate(second)]);
      expect(await first.prepare("SELECT id FROM task_data_upgrades ORDER BY id").all()).toEqual([
        { id: "board-columns-v1" },
        { id: "board-columns-v2" },
      ]);
    } finally {
      await Promise.all([first.close(), second.close()]);
      await fixture.close();
    }
  },
);

test("legacy stages bind all matching types without changing order and still resolve renamed statuses", () => {
  const catalog = [
    { typeId: "t", typeName: "Task", statuses: ["Test", "Start"], statusIds: ["tt", "ts"] },
    { typeId: "s", typeName: "Story", statuses: ["Test"], statusIds: ["st"] },
  ];
  const zones = upgradeZoneColumns(
    normalizeBoardZones([{ id: "a", name: "Flow", parentId: null, statuses: ["Start", "Test", "End"] }]),
    catalog,
  );
  expect(zones[0]?.statuses).toEqual(["Start", "Test", "End"]);
  expect(zones[0]?.bindings).toEqual([
    { label: "Start", ids: ["ts"] },
    { label: "Test", ids: ["tt", "st"] },
  ]);
  const resolve = zoneKeyResolver(zones);
  expect(resolve("st", "Review")).toBe("Test");
  const personal = zoneKeyResolver(bindBoardZones(zones, catalog, true));
  expect(personal("other-space-status", "Test", "s")).toBe("Test");
  expect(personal("other-space-status", "Test", "t")).toBe("Test");
  expect(personal("other-space-status", "Test", "unrelated")).not.toBe("Test");
  expect(resolve("tt", "Test")).toBe("Test");
  expect(bindBoardZones(zones, catalog)).toEqual(zones);
  expect(() => bindBoardZones([{ ...zones[0]!, bindings: [{ label: "Start", ids: ["missing"] }] }], catalog)).toThrow();
  expect(() =>
    bindBoardZones(
      [
        {
          ...zones[0]!,
          bindings: [
            { label: "Start", ids: ["tt"] },
            { label: "End", ids: ["tt"] },
          ],
        },
      ],
      catalog,
    ),
  ).toThrow();
});

test("personal split and merge keep the original override names by ID after a base status is renamed", () => {
  const task = { typeId: "t", typeName: "Task", statuses: ["Test", "Check"], statusIds: ["tt", "tc"] };
  const story = { typeId: "s", typeName: "Story", statuses: ["Test"], statusIds: ["st"] };
  const [zone] = normalizeBoardZones([
    {
      id: "qa",
      name: "QA",
      parentId: null,
      statuses: ["Stage"],
      bindings: [{ label: "Stage", ids: ["tt", "tc", "st"] }],
    },
  ]);
  const before = bindBoardZones([zone!], [task, story], true);
  const renamed = [{ ...task, statuses: ["QA", "Check"] }, story];
  const split = bindBoardZones(
    [
      {
        ...zone!,
        statuses: ["Stage · Task", "Stage · Story"],
        bindings: [
          { label: "Stage · Task", ids: ["tc", "tt"], groupLabel: "Stage" },
          { label: "Stage · Story", ids: ["st"], groupLabel: "Stage" },
        ],
      },
    ],
    renamed,
    true,
    before,
  );
  expect(split[0]?.bindings?.map((b) => b.groupLabel)).toEqual(["Stage", "Stage"]);
  const resolve = zoneKeyResolver(split);
  expect(resolve("tt", "QA", "t")).toBe("Stage · Task");
  expect(resolve("other", "Test", "t")).toBe("Stage · Task");
  expect(resolve("other", "Test", "s")).toBe("Stage · Story");
  expect(resolve("other", "Check", "t")).toBe("Stage · Task");
  const merged = bindBoardZones([zone!], renamed, true, split);
  expect(merged).toEqual(before);
  expect(zoneKeyResolver(merged)("other", "Test", "t")).toBe("Stage");
});

test("startup upgrade binds old columns once and retains identifiers, order and limits", async () => {
  const { db, close } = await openBoardFixture();
  try {
    await migrate(db);
    await db.prepare("DELETE FROM task_data_upgrades WHERE id IN ('board-columns-v1','board-columns-v2')").run();
    await db.prepare("INSERT INTO users(id,name,created_at,updated_at) VALUES('owner','Fixture',0,0)").run();
    const zones = normalizeBoardZones([
      { id: "flow", name: "Flow", parentId: null, statuses: ["Before", "Done", "After"], wipLimit: 7 },
    ]);
    await db
      .prepare(
        "INSERT INTO boards(id,name,owner_id,query,zones,created_at,updated_at) VALUES('fixture','Fixture','owner','',?,0,0)",
      )
      .run(JSON.stringify(zones));
    const read = async () =>
      JSON.parse(((await db.prepare("SELECT zones FROM boards WHERE id='fixture'").get()) as { zones: string }).zones);
    await migrate(db);
    const [row] = await read();
    expect(row.statuses[0]).toBe("Before");
    expect(row.statuses.at(-1)).toBe("After");
    expect(row.wipLimit).toBe(7);
    expect(row.bindings).toHaveLength(1);
    expect(row.bindings[0].ids.length).toBeGreaterThan(1);
    expect(row.bindings[0].personal).toHaveLength(row.bindings[0].ids.length);
    expect(row.statuses).toEqual(["Before", "Done", "After"]);
    await migrate(db);
    expect(await read()).toEqual([row]);
  } finally {
    await close();
  }
});

/** Reproduce the complete per-type layout written by the previous local upgrade. */
function oldSplit(catalog: ZoneStatusList[], personal = false): BoardZone[] {
  const grouped = bindBoardZones(starterZones(), catalog, personal);
  const names = new Map(catalog.flatMap((t) => t.statusIds!.map((id) => [id, t.typeName] as const)));
  const columns = grouped.map((zone) => {
    const bindings = zone.bindings.flatMap((b) =>
      b.ids.map((id) => ({
        label: b.ids.length > 1 ? b.label + " · " + names.get(id) : b.label,
        ids: [id],
      })),
    );
    return { ...zone, statuses: bindings.map((b) => b.label), bindings };
  });
  return bindBoardZones(columns, catalog, personal);
}
const widths = (zones: BoardZone[]) =>
  ([1, 2, 3] as const).map((detail) => boardLayout(zones, { ...DEFAULT_BOARD_PREFS, detail }).columns.length);

test("the 51-column installation retains the same status IDs in 15 stages and protects custom splits", async () => {
  const { db, close } = await openBoardFixture();
  try {
    await migrate(db);
    const catalog = await loadZoneStatusCatalog(db, null, false);
    catalog.push({
      typeId: "improvement",
      typeName: "Улучшение",
      statuses: ["Backlog", "To Do", "In Progress", "Done"],
      statusIds: ["im-1", "im-2", "im-3", "im-4"],
    });
    const previous = oldSplit(catalog, true);
    const compact = upgradeZoneColumns(previous, catalog, true);
    expect(widths(previous)).toEqual([3, 7, 51]);
    expect(widths(compact)).toEqual([3, 7, 15]);
    const ids = (zones: BoardZone[]) => zones.flatMap((z) => z.bindings?.flatMap((b) => b.ids) ?? []).sort();
    expect(ids(compact)).toEqual(ids(previous));
    expect(new Set(ids(compact)).size).toBe(51);
    expect(compact).toEqual(upgradeZoneColumns(starterZones(), catalog, true));
    expect(upgradeZoneColumns(compact, catalog, true)).toEqual(compact);
    const manuallyOrdered = structuredClone(previous);
    manuallyOrdered.find((z) => z.id === "Production")!.statuses.reverse();
    expect(upgradeZoneColumns(manuallyOrdered, catalog, true)).toEqual(manuallyOrdered);
    const manual = structuredClone(previous);
    manual.find((z) => z.id === "Test")!.bindings![0]!.groupLabel = "Test";
    expect(upgradeZoneColumns(manual, catalog, true)).toEqual(manual);
    const custom = starterZones();
    custom.find((z) => z.id === "Production")!.statuses.splice(1, 1);
    expect(widths(upgradeZoneColumns(custom, catalog))).toEqual([3, 7, 14]);
  } finally {
    await close();
  }
});

test("upgrade an already migrated starter board exactly once, without rewriting subsequent manual splits", async () => {
  const { db, close } = await openBoardFixture();
  try {
    await migrate(db);
    const catalog = await loadZoneStatusCatalog(db, null, false);
    const split = oldSplit(catalog, true);
    const testZone = split.find((z) => z.id === "Test")!;
    testZone.color = "#007755";
    testZone.wipLimit = 5;
    await db.prepare("DELETE FROM task_data_upgrades WHERE id='board-columns-v2'").run();
    await db.prepare("INSERT INTO users(id,name,created_at,updated_at) VALUES('owner','Fixture',0,0)").run();
    await db
      .prepare(
        "INSERT INTO boards(id,name,owner_id,query,zones,created_at,updated_at) VALUES('fixture','Fixture','owner','',?,0,0)",
      )
      .run(JSON.stringify(split));
    const read = async () =>
      JSON.parse(
        ((await db.prepare("SELECT zones FROM boards WHERE id='fixture'").get()) as { zones: string }).zones,
      ) as BoardZone[];
    await migrate(db);
    const grouped = await read();
    expect(widths(grouped)).toEqual([3, 7, 15]);
    expect(grouped.find((z) => z.id === "Test")).toMatchObject({ color: "#007755", wipLimit: 5, statuses: ["Test"] });
    await db.prepare("UPDATE boards SET zones=? WHERE id='fixture'").run(JSON.stringify(split));
    await migrate(db);
    expect(await read()).toEqual(split);
  } finally {
    await close();
  }
});

const zone = (id: string, parentId: string | null = null): BoardZoneInput => ({
  id,
  name: id,
  parentId,
  statuses: [],
});

test("zone trees reject cycles, reserved IDs, unknown parents and overlapping statuses before persistence", () => {
  expect(() => normalizeBoardZones([zone("a", "b"), zone("b", "a")])).toThrow("zone tree has errors");
  expect(() => normalizeBoardZones([zone(UNMAPPED_ZONE)])).toThrow("zone tree has errors");
  expect(() => normalizeBoardZones([zone("a", "missing")])).toThrow("zone tree has errors");
  expect(() =>
    normalizeBoardZones([
      { ...zone("a"), statuses: ["Ready"] },
      { ...zone("b"), statuses: ["Ready"] },
    ]),
  ).toThrow("zone tree has errors");
});

test("zone normalization preserves hierarchy and submitted order without mutating caller data", () => {
  const input = [
    { ...zone("parent"), name: " Parent ", statuses: [" Ready ", " "] },
    { ...zone("child", "parent"), wipLimit: 3 },
  ];
  const before = structuredClone(input);
  expect(normalizeBoardZones(input)).toEqual([
    { id: "parent", name: "Parent", parentId: null, position: 0, statuses: ["Ready"], wipLimit: null },
    { id: "child", name: "child", parentId: "parent", position: 1, statuses: [], wipLimit: 3 },
  ]);
  expect(input).toEqual(before);
});
