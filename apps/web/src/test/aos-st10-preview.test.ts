import { expect, test } from "vitest";
import { DEFAULT_BOARD_PREFS, type BoardZone } from "@yourtask/contracts";
import { boardZonePreview } from "../features/boards/board-zone-preview";
const zones: BoardZone[] = [
  { id: "root", name: "Process", parentId: null, statuses: [], position: 0, wipLimit: null },
  { id: "middle", name: "Execution", parentId: "root", statuses: [], position: 1, wipLimit: null },
  {
    id: "implementation",
    name: "Implementation",
    parentId: "middle",
    statuses: ["Implementation"],
    position: 2,
    wipLimit: null,
  },
  {
    id: "creation",
    name: "Creation Done",
    parentId: "middle",
    statuses: ["Creation Done"],
    position: 3,
    wipLimit: null,
  },
];
const prefs = { ...DEFAULT_BOARD_PREFS, detail: 3 as const };
test("third-level preview follows IDs and personal overrides even when the viewer collapsed the group", () => {
  const story = { typeId: "story", name: "Test" };
  const bug = { typeId: "bug", name: "Test" };
  const saved = [
    zones[0]!,
    {
      ...zones[1]!,
      statuses: ["Test"],
      bindings: [{ label: "Test", ids: ["s", "b"], personal: [story, bug] }],
    },
  ];
  const draft = [
    saved[0]!,
    {
      ...saved[1]!,
      statuses: ["Test · Story", "Test · Bug"],
      bindings: [
        { label: "Test · Story", ids: ["s"], personal: [story] },
        { label: "Test · Bug", ids: ["b"], personal: [bug] },
      ],
    },
  ];
  const cards = [
    { id: "1", statusId: "s", statusName: "QA", typeId: "story" },
    { id: "2", statusId: "other", statusName: "Test", typeId: "bug" },
  ];
  const open = boardZonePreview(saved, draft, prefs, cards);
  expect(open.columns.map((c) => c.count)).toEqual([1, 1]);
  expect(open).toMatchObject({ levelThreeCount: 2, unknown: 0, affected: 2 });
  const collapsed = boardZonePreview(saved, draft, { ...prefs, collapsed: ["root"] }, cards);
  expect(collapsed).toMatchObject({ levelThreeCount: 2, unknown: 0, affected: 0 });
  expect(collapsed.columns.map((c) => c.count)).toEqual([2]);
});
test("draft L3 order previews unique loaded cards, retains unmapped work and never mutates source", () => {
  const cards = [
    { id: "a", statusName: "Implementation" },
    { id: "b", statusName: "Creation Done" },
    { id: "b", statusName: "Creation Done" },
    { id: "c", statusName: "Review" },
  ];
  const original = JSON.stringify({ zones, cards });
  const result = boardZonePreview(zones, [zones[0]!, zones[1]!, zones[3]!, zones[2]!], prefs, cards);
  expect(result).toMatchObject({ loaded: 3, affected: 2, unknown: 0 });
  expect(result.columns.map((c) => [c.name, c.count, c.unmapped])).toEqual([
    ["Creation Done", 1, false],
    ["Implementation", 1, false],
    ["", 1, true],
  ]);
  expect(JSON.stringify({ zones, cards })).toBe(original);
});
test("mapping changes and unknown statuses stay separate, with no fabricated whole-board denominator", () => {
  const draft = zones.map((z) => (z.id === "creation" ? { ...z, statuses: ["Creation Done", "Review"] } : z));
  const result = boardZonePreview(zones, draft, prefs, [
    { id: "x", statusName: "Review" },
    { id: "masked", statusName: "" },
  ]);
  expect(result).toMatchObject({ loaded: 2, affected: 1, unknown: 1 });
  expect(result.columns.find((c) => c.id === "creation")?.count).toBe(1);
});
test("collapsed current detail is respected and ancestor labels contribute to placement impact", () => {
  expect(
    boardZonePreview(zones, [zones[0]!, zones[1]!, zones[3]!, zones[2]!], { ...prefs, detail: 1 }, [
      { id: "a", statusName: "Creation Done" },
    ]).affected,
  ).toBe(0);
  expect(
    boardZonePreview(
      zones,
      zones.map((z) => (z.id === "root" ? { ...z, name: "Renamed group" } : z)),
      prefs,
      [{ id: "a", statusName: "Creation Done" }],
    ).affected,
  ).toBe(1);
});
