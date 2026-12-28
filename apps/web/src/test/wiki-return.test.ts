import { expect, test } from "vitest";
import { wikiReturnHref } from "../features/tickets/wiki-return";
test("document return context preserves canonical ID, existing query and document anchor without adding a title", () => {
  const target = new URL(
    wikiReturnHref("https://wiki.test/documents/stable-id?mode=read#section-2", "AOS-41", "https://task.test"),
  );
  expect(target.pathname).toBe("/documents/stable-id");
  expect(target.hash).toBe("#section-2");
  expect(target.searchParams.get("mode")).toBe("read");
  expect(target.searchParams.get("task-return")).toBe("https://task.test/tickets/AOS-41");
});
