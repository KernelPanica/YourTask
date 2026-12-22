import { BOARD_SORTS, type Board, type BoardSort } from "@yourtask/contracts";
import { useUpdateBoard } from "../../api/boards";
import { useI18n, type MessageKey } from "../../i18n";
import { useErrorText } from "../directory/shared";

/** Unlike density and lanes this setting is shared by the whole board. */
export function BoardOrderControl({ board }: { board: Board }) {
  const { t } = useI18n();
  const update = useUpdateBoard(board.id);
  const errorText = useErrorText();
  const mode = update.isPending ? (update.variables.sort ?? board.sort) : board.sort;
  return (
    <div className="board-order-control">
      {board.canEdit ? <label htmlFor="board-sort">{t("board.sort")}</label> : <span>{t("board.sort")}</span>}
      {board.canEdit ? (
        <select
          className="board-select"
          id="board-sort"
          value={mode}
          disabled={update.isPending}
          aria-describedby="board-sort-help"
          onChange={(event) => update.mutate({ sort: event.target.value as BoardSort })}
        >
          {BOARD_SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {t(`board.sort.${sort}` as MessageKey)}
            </option>
          ))}
        </select>
      ) : (
        <span>{t(`board.sort.${mode}` as MessageKey)}</span>
      )}
      <small id="board-sort-help">
        {board.canEdit && board.owner.kind === "space" ? t("board.sortShared") + " " : ""}
        {mode === "manual" ? t("board.dragHint") : t("board.autoHint")}
      </small>
      {update.isError && <p role="alert">{errorText(update.error)}</p>}
    </div>
  );
}
