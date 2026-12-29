import { expect, test } from "vitest";
import {
  boardLayout,
  CHIP_NONE,
  DEFAULT_BOARD_PREFS,
  starterZones,
  UNMAPPED_ZONE,
  type BoardCard,
} from "@yourtask/contracts";
import { boardColumnIds, filterBoardCards, populatedBoardLayout } from "../features/boards/board-filtering";
import { readUrl, writeUrl } from "../features/boards/board-preferences";

const card = (key: string, title: string, extra: Partial<BoardCard> = {}): BoardCard => ({
  id: `id-${key}`,
  key,
  title,
  typeId: "type-story",
  spaceId: "space-production",
  statusId: "s-backlog",
  statusName: "Backlog",
  category: "queue",
  waiting: false,
  outcome: null,
  scheme: "type-story:space-production",
  version: 3,
  priority: "normal",
  assignees: [{ id: "u1", name: "Анна Тестова", email: "anna@yourspace.test", deactivated: false }],
  numbers: ["1.2"],
  due: null,
  overdue: false,
  team: { id: "t-frogs", name: "Жабы" },
  streams: [{ id: "g-gd", name: "ГД" }],
  parents: [{ id: "id-AOS-1", key: "AOS-1", title: "Боевая система" }],
  progress: null,
  blocked: false,
  tags: [],
  dims: {},
  rank: null,
  canMove: true,
  ...extra,
});

test("shared preference URL preserves filters and explicitly empty overrides", () => {
  const prefs = {
    ...DEFAULT_BOARD_PREFS,
    chipsOff: [],
    expanded: ["Production"],
    bugsSeparate: true,
    hideEmptyColumns: true,
  };
  const url = writeUrl(new URLSearchParams("q=team%3DFrogs&unrelated=keep"), prefs);
  expect(url.get("q")).toBe("team=Frogs");
  expect(url.get("unrelated")).toBe("keep");
  expect(readUrl({ ...prefs, chipsOff: ["type:old"] }, url)).toEqual(prefs);
  expect(readUrl(prefs, new URLSearchParams("hideEmpty=0")).hideEmptyColumns).toBe(false);
  expect(readUrl(prefs, new URLSearchParams("hideEmpty=invalid")).hideEmptyColumns).toBe(true);
});

test("hiding empty tracks keeps the correct branch and rebuilds spans after status splitting", () => {
  const zones = starterZones().map((zone) =>
    zone.id === "Test" ? { ...zone, statuses: ["Test · Story", "Test · Task"] } : zone,
  );
  const full = boardLayout(zones, DEFAULT_BOARD_PREFS, ["Unmapped"]);
  const ids = boardColumnIds(full.columns);
  const cards = [
    card("AOS-1", "first", { statusName: "Creation" }),
    card("AOS-2", "second", { statusName: "Implementation Done" }),
    card("AOS-3", "third", { statusName: "Test", columnKey: "Test · Task" }),
  ];
  const visible = populatedBoardLayout(full, cards, ids);
  expect(visible.columns.map((column) => column.name)).toEqual(["Creation", "Implementation Done", "Test · Task"]);
  expect(visible.cells.map(({ id, col, colSpan }) => [id, col, colSpan])).toEqual([
    ["Delivery", 1, 3],
    ["Production", 1, 2],
    ["Test", 3, 1],
    ["Production:Creation", 1, 1],
    ["Production:Implementation Done", 2, 1],
    ["Test:Test · Task", 3, 1],
  ]);
  expect(visible.unmapped).toEqual([]);
  expect(full.unmapped).toEqual(["Unmapped"]);
  expect(full.columns).toHaveLength(17);
});

test("empty track projection preserves collapsed groups, hidden header levels and unmapped cards", () => {
  const prefs = { ...DEFAULT_BOARD_PREFS, collapsed: ["Production"], hiddenLevels: [1] };
  const full = boardLayout(starterZones(), prefs, ["Other"]);
  const cards = [card("AOS-1", "a", { statusName: "Implementation" }), card("AOS-2", "b", { statusName: "Other" })];
  const visible = populatedBoardLayout(full, cards, boardColumnIds(full.columns));
  expect(visible.columns.map((column) => column.id)).toEqual(["Production", UNMAPPED_ZONE]);
  expect(visible.cells).toMatchObject([
    { id: "Production", col: 1, row: 1, rowSpan: 2, collapsed: true },
    { id: UNMAPPED_ZONE, col: 2, row: 1, rowSpan: 2 },
  ]);
  expect(visible.unmapped).toEqual(["Other"]);
});

test("invalid URL display choices retain saved defaults", () => {
  const prefs = { ...DEFAULT_BOARD_PREFS };
  expect(readUrl(prefs, new URLSearchParams("detail=99&density=unknown&lanes=unknown&hideEmpty=invalid"))).toEqual(
    prefs,
  );
});

test("multi-value chips hide a card only when every value is disabled", () => {
  const a = card("AOS-1", "multi", { tags: ["one", "two"] });
  const empty = card("AOS-2", "empty");
  const board = { chips: ["tags" as const], sort: "manual" as const };
  expect(filterBoardCards([a, empty], board, ["tags:one"], [], {}, null)).toEqual([a, empty]);
  expect(filterBoardCards([a, empty], board, ["tags:one", "tags:two"], [], {}, null)).toEqual([empty]);
  expect(filterBoardCards([a, empty], board, [`tags:${CHIP_NONE}`], [], {}, null)).toEqual([a]);
});

test("TQL chips intersect with sprint membership without changing input order", () => {
  const a = card("AOS-1", "a");
  const b = card("AOS-2", "b");
  const cards = [b, a];
  const board = { chips: [], sort: "manual" as const };
  const hits = { first: [a.id, b.id], second: [b.id] };
  expect(filterBoardCards(cards, board, [], ["first", "second"], hits, null)).toEqual([b]);
  expect(filterBoardCards(cards, board, [], ["first", "second"], hits, [a.id])).toEqual([]);
  expect(filterBoardCards(cards, board, [], ["unknown"], hits, null)).toEqual([]);
  expect(cards).toEqual([b, a]);
});
