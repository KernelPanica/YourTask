import { printTql, tqlMentions, type TqlQuery } from "@yourtask/contracts";

/** Team boards hide absences until a query explicitly selects ticket types. */
export function teamBoardQuery(query: TqlQuery): string {
  const teamBoard = tqlMentions(query.where, "team") || tqlMentions(query.where, "involvedTeams");
  if (!teamBoard || tqlMentions(query.where, "type")) return printTql(query);
  return printTql({
    ...query,
    where: {
      kind: "and",
      items: [
        { kind: "group", item: query.where! },
        { kind: "cond", field: "type", op: "!=", value: { kind: "word", text: "Absence" } },
      ],
    },
  });
}
