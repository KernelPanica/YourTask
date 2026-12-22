import type { BoardLanes, BoardSort, TqlExpr } from "@yourtask/contracts";

export interface BoardRow {
  id: string;
  name: string;
  kind: "custom" | "mine";
  space_id: string | null;
  owner_id: string | null;
  query: string;
  lanes: BoardLanes;
  sort: BoardSort;
  done_days: number;
  chips: string;
  tql_lanes: string;
  tql_chips: string;
  zones: string;
  is_test: number;
  created_at: number;
  updated_at: number;
}

export const MINE_QUERY = "assignee = me() and statusCategory != done";
/** Больше карточек доска не рисует (R-3.4: доска до 500 карточек ≤ 2 с); остальное — счётчик и совет сузить фильтр. */
export const CARD_LIMIT = 1000;

export const both = (a: TqlExpr | null, b: TqlExpr | null): TqlExpr | null =>
  a && b
    ? {
        kind: "and",
        items: [
          { kind: "group", item: a },
          { kind: "group", item: b },
        ],
      }
    : (a ?? b);
