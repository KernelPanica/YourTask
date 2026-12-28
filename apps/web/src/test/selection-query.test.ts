import { expect, test } from "vitest";
import { searchToTql } from "@yourtask/contracts";
import { boardSelectionQuery } from "../features/boards/selection-query";
test("board handoff preserves grouping, custom fields and trailing ordering", () => {
  const combined = boardSelectionQuery('priority = "high" or priority = "low" order by key desc', 'scope = "core"', [
    "scope",
  ]);
  const parsed = searchToTql(combined, { customFields: ["scope"] });
  expect(parsed.where?.kind).toBe("and");
  expect(parsed.orderBy).toEqual([{ field: "key", dir: "desc" }]);
  expect(combined).toContain("scope");
});
test("empty board or refinement does not create an invalid conjunction", () => {
  expect(boardSelectionQuery("", "", [])).toBe("");
  expect(searchToTql(boardSelectionQuery('priority = "high"', "", [])).where?.kind).toBe("cond");
});
test("personal chip and sprint handoff constrains the exact subset, including an empty selection", () => {
  const query = boardSelectionQuery("", "", [], { keys: ["AOS-2", "AOS-1", "AOS-2"], queries: ['priority = "high"'] });
  const parsed = searchToTql(query);
  expect(parsed.where?.kind).toBe("and");
  if (parsed.where?.kind !== "and") throw new Error("Missing intersection");
  expect(parsed.where.items[1]).toMatchObject({
    field: "key",
    op: "in",
    values: [
      { kind: "string", text: "AOS-1" },
      { kind: "string", text: "AOS-2" },
    ],
  });
  expect(searchToTql(boardSelectionQuery("", "", [], { keys: [] })).where).toMatchObject({
    kind: "and",
  });
});
test("oversized selections fail explicitly instead of dropping personal filters", () => {
  expect(() =>
    boardSelectionQuery("", "", [], { keys: Array.from({ length: 1000 }, (_, index) => `AOS-${index + 1}`) }),
  ).toThrow(/query size/);
});
