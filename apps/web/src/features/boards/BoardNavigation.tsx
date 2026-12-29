import { useEffect, useState, type RefObject } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { BoardStatusOption } from "@yourtask/contracts";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n } from "../../i18n";

export type BoardPanel = "filters" | "view" | "settings";
export function BoardNavigation({
  slug,
  selectionQuery,
  resolveSelection,
  visible,
  total,
  filtered,
  hideEmptyColumns = false,
  panel,
  show,
  planning,
  togglePlanning,
}: {
  slug?: string | undefined;
  selectionQuery?: string | null | undefined;
  resolveSelection?: (() => Promise<string>) | undefined;
  visible: number;
  total: number;
  filtered: boolean;
  hideEmptyColumns?: boolean;
  panel: BoardPanel | null;
  show(panel: BoardPanel): void;
  planning: boolean;
  togglePlanning(): void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [navigating, setNavigating] = useState(false);
  const [navigationError, setNavigationError] = useState(false);
  const transfer = async (target: string) => {
    if (!resolveSelection || navigating) return;
    setNavigating(true);
    setNavigationError(false);
    try {
      const query = await resolveSelection();
      const [path, search] = target.split("?");
      const params = new URLSearchParams(search);
      params.set("q", query);
      if (path === "/search") {
        params.set("view", "table");
        params.set("limit", "500");
        params.set("returnTo", location.pathname + location.search);
      }
      navigate(`${path}?${params}`);
    } catch {
      setNavigationError(true);
    } finally {
      setNavigating(false);
    }
  };
  const ru = locale === "ru";
  const base = slug ? "/spaces/" + encodeURIComponent(slug) : "";
  const query = selectionQuery ? `q=${encodeURIComponent(selectionQuery)}` : "";
  const filterLabel = ru ? "Фильтры" : "Filters";
  const activeFilters = filtered || hideEmptyColumns;
  const viewLabel = ru ? "Вид доски" : "Board view";
  const planningLabel = ru ? "Спринты и бэклог" : "Sprints and backlog";
  return (
    <div className="board-navigation" data-onboarding-anchor="board">
      {navigationError && (
        <p role="alert">
          {ru
            ? "Выборка изменилась или недоступна. Обновите доску и повторите переход."
            : "Selection changed or is unavailable. Refresh the board and retry."}
        </p>
      )}
      <nav className="board-tabs" aria-label={t("spaceNav.label")}>
        <span aria-current="page">
          <StudioIcon name="Kanban" size={18} filled />
          {ru ? "Доска" : "Board"}
        </span>
        {slug ? (
          <>
            {resolveSelection ? (
              <>
                <button
                  type="button"
                  className="board-selection-transfer"
                  disabled={navigating}
                  onClick={() => void transfer("/search")}
                >
                  <StudioIcon name="ListBullets" size={18} />
                  {ru ? "Список" : "List"}
                </button>
                <button
                  type="button"
                  className="board-selection-transfer"
                  disabled={navigating}
                  onClick={() => void transfer(base + "/tree")}
                >
                  <StudioIcon name="TreeStructure" size={18} />
                  {ru ? "Дерево" : "Tree"}
                </button>
              </>
            ) : (
              <>
                <Link
                  aria-disabled={selectionQuery === null}
                  onClick={(event) => {
                    if (selectionQuery === null) event.preventDefault();
                  }}
                  to={base + "?tab=tickets" + (query ? `&${query}` : "")}
                >
                  <StudioIcon name="ListBullets" size={18} />
                  {ru ? "Список" : "List"}
                </Link>
                <Link
                  aria-disabled={selectionQuery === null}
                  onClick={(event) => {
                    if (selectionQuery === null) event.preventDefault();
                  }}
                  to={base + "/tree" + (query ? `?${query}` : "")}
                >
                  <StudioIcon name="TreeStructure" size={18} />
                  {ru ? "Дерево" : "Tree"}
                </Link>
              </>
            )}
            <Link to={base + "?tab=milestones"}>
              <StudioIcon name="PushPin" size={18} />
              {ru ? "Вехи" : "Milestones"}
            </Link>
          </>
        ) : (
          <Link to="/boards">{t("shell.boards")}</Link>
        )}
      </nav>
      <div className="board-navigation__tools">
        {filtered && (
          <span className="board-visible-count">
            {visible} / {total}
          </span>
        )}
        <button
          type="button"
          className="board-planning-toggle"
          aria-label={planningLabel}
          title={planningLabel}
          aria-expanded={planning}
          aria-controls="board-planning"
          onClick={togglePlanning}
        >
          <StudioIcon name="CalendarBlank" size={18} />
        </button>
        <button
          type="button"
          aria-label={filterLabel}
          title={filterLabel}
          aria-haspopup="dialog"
          aria-expanded={panel === "filters"}
          data-active={activeFilters}
          onClick={() => show("filters")}
        >
          <StudioIcon name="FunnelSimple" size={18} filled={activeFilters} />
          <span>{filterLabel}</span>
        </button>
        <button
          type="button"
          data-tour-view=""
          aria-label={viewLabel}
          title={viewLabel}
          aria-haspopup="dialog"
          aria-expanded={panel === "view"}
          onClick={() => show("view")}
        >
          <StudioIcon name="SlidersHorizontal" size={18} />
          <span>{ru ? "Вид" : "View"}</span>
        </button>
      </div>
    </div>
  );
}

/** A shared column is in waiting only when every underlying status is in waiting. */
export function waitingColumns(options: BoardStatusOption[]) {
  const grouped = new Map<string, boolean>();
  for (const status of options) {
    const key = status.columnKey ?? status.name;
    grouped.set(key, status.waiting && grouped.get(key) !== false);
  }
  return new Set([...grouped].filter(([, waiting]) => waiting).map(([key]) => key));
}

export function automaticZoneColor(statuses: string[], options: BoardStatusOption[]) {
  const actual = options.filter((status) => statuses.includes(status.columnKey ?? status.name));
  if (!actual.length) return "#8993a3";
  if (actual.every((s) => s.category === "done")) return "#3da87a";
  if (actual.every((s) => s.waiting)) return "#d6a342";
  if (actual.some((s) => s.category === "in_progress")) return "#6098da";
  return "#8993a3";
}

/** Use the actual track width including the gutter. Swiping and arrow keys stay in sync. */
export function columnStep(area: HTMLElement, count: number) {
  const header = area.querySelector<HTMLElement>(".board-head");
  if (!header || !count) return 0;
  const gap = parseFloat(getComputedStyle(header).columnGap) || 0;
  return (header.scrollWidth + gap) / count;
}

export function ColumnPager({ area, count }: { area: RefObject<HTMLDivElement | null>; count: number }) {
  const [selected, setSelected] = useState(0);
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    const track = () => {
      const stride = columnStep(node, count);
      setSelected(stride > 0 ? Math.max(0, Math.min(count - 1, Math.round(node.scrollLeft / stride))) : 0);
    };
    track();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(track) : null;
    observer?.observe(node);
    node.addEventListener("scroll", track, { passive: true });
    return () => {
      observer?.disconnect();
      node.removeEventListener("scroll", track);
    };
  }, [area, count]);
  return <ColumnControls area={area} selected={selected} count={count} />;
}

export function ColumnControls({
  area,
  selected,
  count,
}: {
  area: RefObject<HTMLDivElement | null>;
  selected: number;
  count: number;
}) {
  const ru = useI18n().locale === "ru";
  const move = (offset: number) => {
    const node = area.current;
    if (!node) return;
    const target = selected + offset;
    node.scrollLeft = target * columnStep(node, count);
    const pager = node.querySelectorAll(".board-head .board-pager")[target];
    if (pager) {
      const buttons = pager.querySelectorAll("button");
      const next = offset > 0 ? buttons[1] : buttons[0];
      (next?.disabled ? pager.querySelector<HTMLButtonElement>("button:enabled") : next)?.focus({
        preventScroll: true,
      });
    }
  };
  if (count < 2) return null;
  return (
    <div className="board-pager">
      <button
        type="button"
        aria-label={ru ? "Предыдущая колонка" : "Previous column"}
        disabled={!selected}
        onClick={() => move(-1)}
      >
        <StudioIcon name="CaretLeft" size={17} />
      </button>
      <span aria-live="polite">
        {selected + 1} {ru ? "из" : "of"} {count}
      </span>
      <button
        type="button"
        aria-label={ru ? "Следующая колонка" : "Next column"}
        disabled={selected >= count - 1}
        onClick={() => move(1)}
      >
        <StudioIcon name="CaretRight" size={17} />
      </button>
    </div>
  );
}
