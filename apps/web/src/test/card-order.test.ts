import { describe, expect, test } from "vitest";
import { placementAt, reorderCards } from "../features/boards/cardOrder";

describe("card drop intent", () => {
  const keys = ["A", "B", "C", "D"];
  test("centre swaps and edges insert in either direction without moving the other cards", () => {
    expect(reorderCards(keys, "A", "D", placementAt(0.5, true))).toEqual(["D", "B", "C", "A"]);
    expect(reorderCards(keys, "A", "D", placementAt(0.08, true))).toEqual(["B", "C", "A", "D"]);
    expect(reorderCards(keys, "D", "A", placementAt(0.92, true))).toEqual(["A", "D", "B", "C"]);
    expect(reorderCards(keys, "A", null, "after")).toEqual(["B", "C", "D", "A"]);
    expect(reorderCards(keys, "B", "B", "swap")).toBeNull();
    expect(reorderCards(keys, "B", "C", "before")).toBeNull();
    expect(reorderCards(keys, "B", "A", "after")).toBeNull();
    expect(keys).toEqual(["A", "B", "C", "D"]);
  });
  test("a foreign card can be inserted but cannot replace the card under the pointer", () => {
    expect(placementAt(0.45, false)).toBe("before");
    expect(placementAt(0.55, false)).toBe("after");
    expect(reorderCards(keys, "E", "B", "before")).toEqual(["A", "E", "B", "C", "D"]);
    expect(reorderCards(keys, "E", "B", "swap")).toBeNull();
    expect(reorderCards(keys, "B", "E", "after")).toBeNull();
    expect(reorderCards([], "A", null, "after")).toEqual(["A"]);
  });
});
