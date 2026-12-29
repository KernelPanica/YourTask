import { expect, test } from "vitest";
import { wikiReturnHref } from "../features/tickets/wiki-return";
test("return to the same ticket tab and comment, without passing a title or a different ticket's context", () => {
  const page = "https://task.test/tickets/AOS-41?title=private&tab=comments#comment-15";
  const back = (key: string) =>
    new URL(wikiReturnHref("https://wiki.test/documents/a", key, page)).searchParams.get("task-return");
  expect(back("AOS-41")).toBe("https://task.test/tickets/AOS-41?tab=comments#comment-15");
  expect(back("AOS-42")).toBe("https://task.test/tickets/AOS-42");
});
test("document return context preserves canonical ID, existing query and document anchor without adding a title", () => {
  const target = new URL(
    wikiReturnHref("https://wiki.test/documents/stable-id?mode=read#section-2", "AOS-41", "https://task.test"),
  );
  expect(target.pathname).toBe("/documents/stable-id");
  expect(target.hash).toBe("#section-2");
  expect(target.searchParams.get("mode")).toBe("read");
  expect(target.searchParams.get("task-return")).toBe("https://task.test/tickets/AOS-41");
});
