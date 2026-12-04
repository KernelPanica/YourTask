import { expect, test } from "vitest";
import { parseTql, wipCount, type BoardCard } from "@yourtask/contracts";
import { teamBoardQuery } from "../src/boards/default-query.js";

test("team defaults exclude Absence without changing a query that explicitly selects types", () => {
  expect(teamBoardQuery(parseTql("team = Frogs or involvedTeams = Frogs order by due asc"))).toBe(
    "(team = Frogs or involvedTeams = Frogs) and type != Absence order by due asc",
  );
  const include = "team = Frogs and type in (Absence, Task)";
  expect(teamBoardQuery(parseTql(include))).toBe(include);
  expect(teamBoardQuery(parseTql("assignee = me()"))).toBe("assignee = me()");
});

test("WIP ignores Absence even when an administrator gives its status an active category", () => {
  const card = (id: string, typeKey: string) =>
    ({
      id,
      typeKey,
      typeId: `type-${typeKey}`,
      statusName: "Working",
      category: "in_progress",
      waiting: false,
    }) as BoardCard;
  const work = card("work", "task");
  expect(wipCount([work, work, card("leave", "absence")], ["Working"])).toBe(1);
});
