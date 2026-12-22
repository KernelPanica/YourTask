import { CHIP_NONE, compareCards, type BoardCard } from "@yourtask/contracts";
import type { LoadedBoard } from "../../api/boards";
import { valuesOf } from "./lanes";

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
