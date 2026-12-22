import { expect, test } from "vitest";
import { CHIP_NONE, DEFAULT_BOARD_PREFS, type BoardCard } from "@yourtask/contracts";
import { filterBoardCards } from "../features/boards/board-filtering";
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
  const prefs = { ...DEFAULT_BOARD_PREFS, chipsOff: [], expanded: ["Production"], bugsSeparate: true };
  const url = writeUrl(new URLSearchParams("q=team%3DFrogs&unrelated=keep"), prefs);
  expect(url.get("q")).toBe("team=Frogs");
  expect(url.get("unrelated")).toBe("keep");
  expect(readUrl({ ...prefs, chipsOff: ["type:old"] }, url)).toEqual(prefs);
});

test("invalid URL display choices retain saved defaults", () => {
  const prefs = { ...DEFAULT_BOARD_PREFS };
  expect(readUrl(prefs, new URLSearchParams("detail=99&density=unknown&lanes=unknown"))).toEqual(prefs);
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
