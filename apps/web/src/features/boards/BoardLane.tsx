import { CaretDown, CaretRight, PushPin } from "@phosphor-icons/react";
import type { BoardPrefs } from "@yourtask/contracts";
import { UNMAPPED_ZONE, type BoardColumn, type BoardLanes } from "@yourtask/contracts";
import { useI18n } from "../../i18n";
import type { useBoardMoves } from "./useBoardMoves";

import type { CSSProperties, ReactNode } from "react";
import { creationTarget, type CreationTarget, type Lane } from "./lanes";
interface Props {
  lane: Lane;
  name: string;
  mode: BoardLanes;
  prefs: BoardPrefs;
  setPrefs(patch: Partial<BoardPrefs>): void;
  columns: BoardColumn[];
  columnIds: ReadonlyMap<string, string>;
  grid: CSSProperties;
  moves: Pick<
    ReturnType<typeof useBoardMoves>,
    "drag" | "over" | "setOver" | "canDrop" | "columnName" | "columnFeedback" | "onCellDrop" | "onCellOver"
  >;
  createButton: ((column: BoardColumn, target: CreationTarget) => ReactNode) | undefined;
  renderCard(entry: Lane["cards"][number], column: BoardColumn): ReactNode;
}

/** A collapsible lane owns its column drop targets; ticket rendering stays with the screen. */
export function BoardLane({
  lane,
  name,
  mode,
  prefs,
  setPrefs,
  columns,
  columnIds,
  grid,
  moves,
  createButton,
  renderCard,
}: Props) {
  const { t } = useI18n();
  const { drag, over, setOver, canDrop, columnName, onCellDrop, onCellOver } = moves;
  const collapsed = prefs.lanesCollapsed.includes(lane.id);
  const target = creationTarget(lane, mode);
  const unique = new Set(lane.cards.map((entry) => entry.card.id)).size;
  return (
    <section aria-label={lane.title || name} className="board-lane" key={lane.id} style={{ minWidth: grid.minWidth }}>
      {lane.id !== "all" ? (
        <h2 className="board-lane__title">
          <button
            aria-expanded={!collapsed}
            className="board-lane__toggle"
            onClick={() =>
              setPrefs({
                lanesCollapsed: collapsed
                  ? prefs.lanesCollapsed.filter((id) => id !== lane.id)
                  : [...prefs.lanesCollapsed, lane.id],
              })
            }
            type="button"
          >
            {collapsed ? <CaretRight aria-hidden="true" size={14} /> : <CaretDown aria-hidden="true" size={14} />}
            {lane.pinned ? <PushPin aria-label={t("board.lanes.pinned")} size={14} /> : null}
            {lane.key ? <span className="board-lane__key">{lane.key}</span> : null}
            <span>{lane.title}</span>
          </button>
          {lane.pinned ? <code className="board-lane__meta">{lane.pinned}</code> : null}
          <span className="board-lane__meta">{t("board.laneCount", { count: unique })}</span>
        </h2>
      ) : null}
      {collapsed ? null : (
        <div className="board-row" style={grid}>
          {columns.map((column) => {
            const entries = lane.cards.filter(
              ({ card }) => columnIds.get(card.columnKey ?? card.statusName) === column.id,
            );
            const cards = entries.map(({ card }) => card);
            const allowed = canDrop(column, cards);
            const feedback = moves.columnFeedback(column, cards);
            return (
              <div
                aria-label={columnName(column) || t("board.unmapped")}
                className={`board-cell ${drag ? (allowed ? "board-cell--can" : "board-cell--cannot") : ""} ${feedback ? `board-cell--${feedback.kind}` : ""} ${over?.column === column.id && over.lane === lane.id ? "board-cell--over" : ""}`}
                key={column.id}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
                }}
                onDragOver={(event) => onCellOver(event, column, lane.id, cards)}
                onDrop={(event) => onCellDrop(event, column, lane.id, cards)}
                role="group"
              >
                {feedback ? (
                  <p className="board-cell__readiness" role="status">
                    {feedback.text}
                  </p>
                ) : null}
                {entries.map((entry) => renderCard(entry, column))}
                {createButton && target && column.id !== UNMAPPED_ZONE ? createButton(column, target) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
