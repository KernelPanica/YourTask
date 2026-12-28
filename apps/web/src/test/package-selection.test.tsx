import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { usePackageSelection } from "../features/consolidation/package-selection";
test("explicit choices persist across pages and presentation changes, while a different cohort clears them", () => {
  const { result, rerender } = renderHook(
    ({ context, page }: { context: string; page: number }) => ({
      ...usePackageSelection(context, 'space in ("one","two")'),
      page,
    }),
    { initialProps: { context: "same-where", page: 0 } },
  );
  act(() => result.current.selectPage(Array.from({ length: 20 }, (_, i) => `AOS-${i + 1}`)));
  rerender({ context: "same-where", page: 1 });
  act(() => result.current.selectPage(Array.from({ length: 20 }, (_, i) => `AOS-${i + 21}`)));
  expect(result.current.keys).toHaveLength(40);
  rerender({ context: "same-where", page: 0 });
  expect(result.current.selected("AOS-21")).toBe(true);
  expect(result.current.keys).toHaveLength(40);
  act(() => result.current.deselectPage(["AOS-1", "AOS-2"]));
  expect(result.current.keys).toHaveLength(38);
  rerender({ context: "different-where", page: 0 });
  expect(result.current.keys).toEqual([]);
  expect(result.current.all).toBe(false);
});
test("all-matching uses an explicit query with reversible exclusions and never replaces it with the visible page", () => {
  const { result } = renderHook(() => usePackageSelection("stable", 'team = "synthetic"'));
  act(() => result.current.allMatching());
  act(() => result.current.toggle("AOS-30"));
  expect(result.current.selection).toEqual({
    query: 'team = "synthetic"',
    excludeKeys: ["AOS-30"],
    includeDescendants: false,
  });
  expect(result.current.selected("AOS-30")).toBe(false);
  expect(result.current.selected("AOS-900")).toBe(true);
  act(() => result.current.selectPage(["AOS-30"]));
  expect(result.current.excluded).toEqual([]);
  expect("query" in result.current.selection ? result.current.selection.query : undefined).toBe('team = "synthetic"');
});
test("an over-limit page is rejected as a whole and common keys are deduplicated", () => {
  const { result } = renderHook(() => usePackageSelection("bounded", ""));
  act(() => result.current.selectPage(["AOS-1", "AOS-1"]));
  expect(result.current.keys).toEqual(["AOS-1"]);
  act(() => result.current.selectPage(Array.from({ length: 201 }, (_, i) => `AOS-${i + 1}`)));
  expect(result.current.keys).toEqual(["AOS-1"]);
  act(() => result.current.selectPage(Array.from({ length: 200 }, (_, i) => `AOS-${i + 1}`)));
  expect(result.current.keys).toHaveLength(200);
  act(() => result.current.toggle("AOS-999"));
  expect(result.current.keys).toHaveLength(200);
});
test("all-matching exclusion batches also respect the bound without silently clipping a page", () => {
  const { result } = renderHook(() => usePackageSelection("bounded-exclusions", ""));
  act(() => result.current.allMatching());
  act(() => result.current.deselectPage(Array.from({ length: 201 }, (_, i) => `AOS-${i}`)));
  expect(result.current.excluded).toEqual([]);
  act(() => result.current.deselectPage(Array.from({ length: 200 }, (_, i) => `AOS-${i}`)));
  act(() => result.current.toggle("AOS-999"));
  expect(result.current.excluded).toHaveLength(200);
});
