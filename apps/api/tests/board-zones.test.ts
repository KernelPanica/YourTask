import { expect, test } from "vitest";
import { UNMAPPED_ZONE, type BoardZoneInput } from "@yourtask/contracts";
import { normalizeBoardZones } from "../src/boards/zones.js";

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
