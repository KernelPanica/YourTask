import { CHIP_NONE, compareCards, type BoardCard, type BoardColumn, type BoardLayout } from "@yourtask/contracts";
import type { LoadedBoard } from "../../api/boards";
import { valuesOf } from "./lanes";

/** Match by stable column ID, even when removing empty siblings changes grid positions. First match wins. */
export function boardColumnIds(columns: readonly BoardColumn[]) {
  const ids = new Map<string, string>();
  for (const column of columns) {
    for (const status of column.statuses) {
      if (!ids.has(status)) ids.set(status, column.id);
    }
  }
  return ids;
}

/** Keep the same tracks across all lanes. Count retained leaves up to each header boundary. */
export function populatedBoardLayout(
  layout: BoardLayout,
  shown: readonly BoardCard[],
  columnIds: ReadonlyMap<string, string>,
): BoardLayout {
  const occupied = new Set(shown.map((card) => columnIds.get(card.columnKey ?? card.statusName)));
  const offsets = [0];
  const columns: BoardColumn[] = [];
  for (const column of layout.columns) {
    if (occupied.has(column.id)) columns.push(column);
    offsets.push(columns.length);
  }
  if (columns.length === layout.columns.length) return layout;
  const cells = layout.cells.flatMap((cell) => {
    const start = offsets[cell.col - 1]!;
    const colSpan = offsets[cell.col - 1 + cell.colSpan]! - start;
    return colSpan ? [{ ...cell, col: start + 1, colSpan }] : [];
  });
  const unmapped = layout.unmapped.filter((status) => occupied.has(columnIds.get(status)));
  return { ...layout, columns, cells, unmapped };
}

/** Filter membership composes across dimensions, enabled TQL chips and sprint selection. */
export function filterBoardCards(
  cards: BoardCard[],
  board: Pick<LoadedBoard["board"], "chips" | "sort">,
  chipsOff: readonly string[],
  tqlOn: readonly string[],
  chipHits: LoadedBoard["chipHits"],
  sprintIds: readonly string[] | null,
): BoardCard[] {
  const offSet = new Set(chipsOff);
  // Выключен каждый из значений карточки — скрыта; без значения — по чипу «Без …».
  const hidden = (dim: string, ids: string[]) =>
    ids.length ? ids.every((id) => offSet.has(`${dim}:${id}`)) : offSet.has(`${dim}:${CHIP_NONE}`);
  const onSets = tqlOn.map((id) => new Set(chipHits[id] ?? []));
  return cards
    .filter(
      (card) =>
        (sprintIds === null || sprintIds.includes(card.id)) &&
        board.chips.every((dim) =>
          dim === "type"
            ? !hidden("type", [card.typeId])
            : !hidden(
                dim,
                valuesOf(card, dim).map((v) => v.id),
              ),
        ) &&
        onSets.every((set) => set.has(card.id)),
    )
    .sort(compareCards(board.sort));
}
