import { expect, test } from "vitest";
import { paletteSearchQuery } from "../features/search/CommandPalette";

test("pasted import references use exact TQL without fetching legacy URLs", () => {
  expect(paletteSearchQuery("T-57")).toBe('key = "T-57"');
  expect(paletteSearchQuery("AOS-57")).toBe('key = "AOS-57"');
  expect(paletteSearchQuery("General #57")).toBe('legacyNumber = "General #57"');
  expect(paletteSearchQuery("General [#57](project/general-fk/t/57)")).toBe('legacyNumber = "General #57"');
  expect(paletteSearchQuery("camera issue")).toBe("camera issue");
});
