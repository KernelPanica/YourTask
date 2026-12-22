import { expect, test } from "vitest";
import { moveZone, orderedZones, shiftZone, zoneDepth } from "../features/boards/zoneOrder";
const zone = (id: string, parentId: string | null = null) => ({ id, name: id, parentId, statuses: [], wipLimit: 3 });
const a = zone("a"),
  b = zone("b"),
  c = zone("c", "a"),
  d = zone("d", "a"),
  e = zone("e", "c");
const source = [a, b, c, d, e];
test("groups move with all nested children, preserving their metadata", () => {
  expect(orderedZones(source)).toEqual([a, c, e, d, b]);
  expect(shiftZone(source, "a", 1)).toEqual([b, a, c, e, d]);
  expect(shiftZone(source, "c", -1)).toBe(source);
  expect(shiftZone(source, "d", -1)).toEqual([a, d, c, e, b]);
  expect(zoneDepth(source, "e")).toBe(2);
});
test("drop inside and at a sibling boundary reparents just the subtree root", () => {
  const next = moveZone(source, "c", "b", "inside");
  expect(next).toEqual([a, d, b, zone("c", "b"), e]);
  expect(moveZone(next, "c", "d", "before")).toEqual([a, c, e, d, b]);
  expect(moveZone(source, "a", "e", "after")).toBe(source);
  expect(moveZone(source, "a", "a", "inside")).toBe(source);
});
