import { printTql, searchToTql, type TqlExpr } from "@yourtask/contracts";

/** Preserve structured predicates and their grouping; never concatenate around ORDER BY. */
export function boardSelectionQuery(
  base: string,
  refine: string,
  customFields: string[],
  personal: { keys?: readonly string[]; queries?: readonly string[] } = {},
): string {
  const options = { customFields };
  const original = searchToTql(base, options);
  const extra = searchToTql(refine, options);
  const items: TqlExpr[] = [
    original.where,
    extra.where,
    ...(personal.queries ?? []).map((query) => searchToTql(query, options).where),
  ].filter((item) => item !== null);
  if (personal.keys) {
    const keys = [...new Set(personal.keys)].sort();
    items.push(
      keys.length
        ? { kind: "cond", field: "key", op: "in", values: keys.map((text) => ({ kind: "string", text })) }
        : {
            kind: "and",
            items: [
              { kind: "cond", field: "priority", op: "=", value: { kind: "string", text: "high" } },
              { kind: "cond", field: "priority", op: "!=", value: { kind: "string", text: "high" } },
            ],
          },
    );
  }
  const result = printTql({
    where: items.length > 1 ? { kind: "and", items } : (items[0] ?? null),
    orderBy: extra.orderBy.length ? extra.orderBy : original.orderBy,
  });
  if (result.length > 4000) throw new Error("Selection exceeds the supported query size");
  return result;
}
