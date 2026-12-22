import { useEffect, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import type { BoardStatusOption } from "@yourtask/contracts";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n } from "../../i18n";

export type BoardPanel = "filters" | "view" | "settings";
export function BoardNavigation({
  slug,
  visible,
  total,
  filtered,
  panel,
  show,
  planning,
  togglePlanning,
}: {
  slug?: string | undefined;
  visible: number;
  total: number;
  filtered: boolean;
  panel: BoardPanel | null;
  show(panel: BoardPanel): void;
  planning: boolean;
  togglePlanning(): void;
}) {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const base = slug ? "/spaces/" + encodeURIComponent(slug) : "";
  const filterLabel = ru ? "Фильтры" : "Filters";
  const viewLabel = ru ? "Вид доски" : "Board view";
  const planningLabel = ru ? "Спринты и бэклог" : "Sprints and backlog";
  return (
    <div className="board-navigation" data-onboarding-anchor="board">
      <nav className="board-tabs" aria-label={t("spaceNav.label")}>
        <span aria-current="page">
          <StudioIcon name="Kanban" size={18} filled />
          {ru ? "Доска" : "Board"}
        </span>
        {slug ? (
          <>
            <Link to={base + "?tab=tickets"}>
              <StudioIcon name="ListBullets" size={18} />
              {ru ? "Список" : "List"}
            </Link>
            <Link to={base + "/tree"}>
              <StudioIcon name="TreeStructure" size={18} />
              {ru ? "Дерево" : "Tree"}
            </Link>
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
          data-active={filtered}
          onClick={() => show("filters")}
        >
          <StudioIcon name="FunnelSimple" size={18} filled={filtered} />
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

export function automaticZoneColor(statuses: string[], options: BoardStatusOption[]) {
  const actual = options.filter((status) => statuses.includes(status.name));
  if (!actual.length) return "#8993a3";
  if (actual.every((s) => s.category === "done")) return "#3da87a";
  if (actual.every((s) => s.waiting || /^(test|review|проверка|тест)$/i.test(s.name))) return "#d6a342";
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
