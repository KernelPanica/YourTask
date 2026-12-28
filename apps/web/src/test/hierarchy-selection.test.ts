import { expect, test } from "vitest";
import { hierarchySelection } from "../features/boards/hierarchy-selection";
const card = (id: string, typeId: string, parents: string[] = []) => ({
  id,
  typeId,
  parents: parents.map((id) => ({ id, key: id, title: id })),
});
test("type sets and child depth traverse a shared child once and collapse without changing ticket identities", () => {
  const cards = [
    card("goal", "goal"),
    card("epic", "epic", ["goal"]),
    card("task", "task", ["goal", "epic"]),
    card("request", "request", ["task"]),
  ];
  expect(hierarchySelection(cards, ["goal"], 0).map((c) => c.id)).toEqual(["goal"]);
  expect(hierarchySelection(cards, ["goal"], 1).map((c) => c.id)).toEqual(["goal", "epic", "task"]);
  expect(hierarchySelection(cards, ["goal"], -1)).toEqual(cards);
  expect(hierarchySelection(cards, ["task", "request"], 0).map((c) => c.id)).toEqual(["task", "request"]);
});
test("all children supports over five thousand nodes and terminates on malformed cycles", () => {
  const cards = Array.from({ length: 5001 }, (_, i) =>
    card(String(i), i === 0 ? "root" : "task", i ? [String(i - 1)] : ["5000"]),
  );
  expect(hierarchySelection(cards, ["root"], -1)).toHaveLength(5001);
  expect(hierarchySelection(cards, ["root"], 2).map((c) => c.id)).toEqual(["0", "1", "2"]);
});
