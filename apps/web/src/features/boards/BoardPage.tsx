import { usePackageSelection } from "../consolidation/package-selection";
import { PackageSelectionBar } from "../consolidation/PackageSelectionBar";
import { BoardHierarchyViews } from "./BoardHierarchyViews";
import { hierarchySelection, type HierarchyView } from "./hierarchy-selection";
import { BoardSharedFilters } from "./BoardSharedFilters";
import { BoardTransitionDialog } from "./BoardTransitionDialog";
import { CaretDown, CaretRight, Warning, X } from "@phosphor-icons/react";
import {
  BOARD_LANES,
  UNMAPPED_ZONE,
  boardLayout,
  wipCount,
  type BoardCard,
  type BoardColumn,
  type BoardLanes,
  type TqlProblem,
} from "@yourtask/contracts";
import "@yourworkspace/tokens/styles.css";
import { Button, Checkbox, Dialog, Disclosure } from "@yourworkspace/ui";
import "@yourworkspace/ui/styles.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { useBoard, useBoardFilter, type LoadedBoard } from "../../api/boards";
import { api, ApiError } from "../../api/client";
import { useFields, useMe, useSpaces, useTicketTypes } from "../../api/hooks";
import { useMyRework } from "../../api/rework";
import { ErrorState, Loading } from "../../app/states";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n, type MessageKey } from "../../i18n";
import { MechanicHint, useOnboardingCopy } from "../onboarding/MechanicHint";
import { ProcessHints } from "../onboarding/ProcessHints";
import { FilterTemplates } from "../search/FilterTemplates";
import { TqlReference, TqlProblemView, useTqlProblemText } from "../search/QueryEditor";
import { useErrorText } from "../directory/shared";
import { BulkActions } from "../tickets/BulkActions";
import { creationSpaces } from "../tickets/creation-spaces";
import { BoardBacklog } from "./BoardBacklog";
import { BoardCardSettings } from "./BoardCardSettings";
import { CardView } from "./BoardCardView";
import { BoardDisplayControls } from "./BoardDisplayControls";
import { BoardOrderControl } from "./BoardOrderControl";
import { BoardDrawer, useCompactBoard } from "./BoardDrawer";
import { BoardFilterChips } from "./BoardFilterChips";
import { BoardWorkload, PersonalReworkRow } from "./BoardIndicators";
import { BoardLane } from "./BoardLane";
import {
  BoardNavigation,
  ColumnControls,
  ColumnPager,
  automaticZoneColor,
  waitingColumns,
  type BoardPanel,
} from "./BoardNavigation";
import { BoardSettings } from "./BoardSettings";
import { StatusChooser } from "./BoardStatusChooser";
import { CreateOnBoard } from "./CreateOnBoard";
import { SprintPanel } from "./SprintPanel";
import { WipExceptionDialog } from "./WipExceptionDialog";
import "./board-create.css";
import { boardColumnIds, filterBoardCards, populatedBoardLayout } from "./board-filtering";
import "./board-filters.css";
import "./board-mobile.css";
import { useBoardPersonal } from "./board-personal";
import "./board-personal.css";
import { writeUrl } from "./board-preferences";
import "./board-rework.css";
import type { NoticeState } from "./board-screen-types";
import "./board-sdk.css";
import "./board-shared.css";
import "./board-studio.css";
import "./board-order.css";
import "./board-wip.css";
import { boardSelectionQuery } from "./selection-query";
import { lanesFor, type CreationTarget } from "./lanes";
import { useBoardMoves } from "./useBoardMoves";
import { useBoardPan } from "./useBoardPan.js";
import { useBoardViewport } from "./useBoardViewport";
import { useBoardPreferences } from "./useBoardPreferences";

/**
 * Доска (R-2.18, R-2.19; YT-16): базовый фильтр TQL, колонки-зоны с деревом и детализацией 1 / 2 / 3,
 * дорожки, чипы, перетаскивание за всю карточку с выбором статуса, три плотности, живые изменения.
 * Детализация, свёрнутые зоны и уровни, плотность и чипы — личные настройки и часть адреса.
 */
export function BoardPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { t } = useI18n();
  const q = params.get("q") ?? "";
  const board = useBoard(id, q);
  if (board.isPending) return <Loading />;
  if (board.isError && q && board.error instanceof ApiError && board.error.code === "tql_invalid") {
    const reset = new URLSearchParams(params);
    reset.delete("q");
    const problem = board.error.problem?.tql as TqlProblem | undefined;
    return (
      <div className="board-refine-recovery">
        {problem ? <TqlProblemView text={q} problem={problem} /> : <p role="alert">{t("error.tql_invalid")}</p>}
        <Button onClick={() => setParams(reset, { replace: true })}>{t("board.refineClear")}</Button>
      </div>
    );
  }
  if (board.isError) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  return <BoardScreen key={board.data.board.id} data={board.data} />;
}

function BoardScreen({ data }: { data: LoadedBoard }) {
  const onboardingText = useOnboardingCopy();
  const { t, locale } = useI18n();
  const types = useTicketTypes();
  const selectionFields = useFields();
  const me = useMe().data;
  const { board, cards, schemes } = data;
  const [personal, setPersonal] = useBoardPersonal(me?.user.id ?? "anonymous", board.id);
  const personalRework = useMyRework(board.kind === "mine");
  const spaces = useSpaces();
  const ownerSpaceId = board.owner.kind === "space" ? board.owner.spaceId : null;
  const allowed = creationSpaces(spaces.data?.items);
  const canCreateOnBoard = ownerSpaceId ? allowed.some((space) => space.id === ownerSpaceId) : allowed.length > 0;
  const [hierarchy, setHierarchy] = useState<HierarchyView | null>(null);
  const selectable = (card: BoardCard) => Boolean(card.permissions?.bulk);
  const { params, setParams, prefs, setPrefs, toggleZone } = useBoardPreferences(board.id, data.prefs);
  const [sprintIds, setSprintIds] = useState<string[] | null>(() => (params.get("sprint") ? [] : null));
  const [notice, setNotice] = useState<NoticeState>(null);
  const spaceWorkload = board.owner.kind === "space" ? data.wip : undefined;
  const overloaded = useMemo(
    () => new Map(spaceWorkload?.panel.filter((item) => item.level === "over").map((item) => [item.person.id, item])),
    [spaceWorkload],
  );
  const [panel, setPanel] = useState<BoardPanel | null>(null);
  const boardArea = useRef<HTMLElement>(null);
  const compact = useCompactBoard(boardArea);
  const viewLabel = locale === "en" ? "Board view" : "Вид доски";
  const settingsClose = useRef<null | (() => void)>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const returnLocation = useLocation();
  useLayoutEffect(() => {
    const scroll = returnLocation.state?.boardScroll;
    if (!scroll || !scrollArea.current) return;
    const position = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0);
    scrollArea.current.scrollLeft = position(scroll.left);
    scrollArea.current.scrollTop = position(scroll.top);
    if (document.scrollingElement) document.scrollingElement.scrollTop = position(scroll.page);
    const focus = returnLocation.state?.boardFocus;
    if (typeof focus?.key === "string" && ["title", "key"].includes(focus.part)) {
      const selector = `[data-board-key="${CSS.escape(focus.key)}"] [data-board-ticket-link="${focus.part}"]`;
      boardArea.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    }
  }, [returnLocation.key]);
  const [createTarget, setCreateTarget] = useState<{ columnId: string; target?: CreationTarget } | null>(null);

  const typeOf = (id: string) => types.data?.items.find((item) => item.id === id);
  const boardName = board.kind === "mine" ? t("boards.mine") : board.name;
  const lanesMode = prefs.lanes ?? board.lanes;
  // Use the ticket's space even on personal boards: each type can have a space-specific workflow.
  const workflowTickets = [...new Map(cards.map((card) => [card.scheme, card])).values()];
  const workflows = workflowTickets.length
    ? workflowTickets.map((card) => {
        const space = spaces.data?.items.find((item) => item.id === card.spaceId);
        return {
          id: card.scheme,
          href: `/types/${encodeURIComponent(card.typeId)}/scheme?space=${encodeURIComponent(card.spaceId)}`,
          label: `${typeOf(card.typeId)?.name ?? card.typeId} · ${space?.name ?? card.key}`,
        };
      })
    : board.owner.kind === "space"
      ? (types.data?.items ?? []).map((type) => ({
          id: type.id,
          href: `/types/${encodeURIComponent(type.id)}/scheme?space=${encodeURIComponent(ownerSpaceId!)}`,
          label: `${type.name} · ${board.owner.kind === "space" ? board.owner.spaceName : ""}`,
        }))
      : [];

  const fullLayout = useMemo(
    () => boardLayout(board.zones, prefs, [...new Set(cards.map((card) => card.columnKey ?? card.statusName))]),
    [board.zones, prefs, cards],
  );
  const schemeOptions = useMemo(() => Object.values(schemes).flat(), [schemes]);
  const waiting = useMemo(() => waitingColumns(schemeOptions), [schemeOptions]);

  const fieldName = (key: string) => data.dimensions.find((item) => item.key === key)?.name ?? key;
  const tqlOn = prefs.tqlOn.filter((id) => board.tqlChips.some((chip) => chip.id === id));
  const filtered = useMemo(() => {
    const selected = filterBoardCards(cards, board, prefs.chipsOff, tqlOn, data.chipHits, sprintIds);
    return hierarchy ? hierarchySelection(selected, hierarchy.typeIds, hierarchy.childDepth) : selected;
  }, [cards, prefs.chipsOff, tqlOn.join(","), board.sort, board.chips, data.chipHits, sprintIds, hierarchy]);
  const packageQuery = (() => {
    try {
      return boardSelectionQuery(
        board.query,
        data.refine ?? "",
        selectionFields.data?.items.map((field) => field.key) ?? [],
        {
          queries: board.tqlChips.filter((chip) => tqlOn.includes(chip.id)).map((chip) => chip.query),
          ...(prefs.chipsOff.length || sprintIds || hierarchy ? { keys: filtered.map((card) => card.key).sort() } : {}),
        },
      );
    } catch {
      return undefined;
    }
  })();
  const packageSelection = usePackageSelection(JSON.stringify([board.id, packageQuery]), packageQuery);
  const selectedKeys = packageSelection.keys;
  const [packageOpen, setPackageOpen] = useState(false);
  const selectionWasActive = useRef(false);
  const selectionActive = selectedKeys.length > 0 || packageSelection.all;
  useEffect(() => {
    if (selectionActive && !selectionWasActive.current) setPackageOpen(true);
    selectionWasActive.current = selectionActive;
  }, [selectionActive]);
  const filteredIds = useMemo(() => new Set(filtered.map((card) => card.id)), [filtered]);
  const shown = useMemo(
    () =>
      prefs.bugsSeparate
        ? filtered
        : filtered.filter((card) => !card.reworkStoryIds?.some((id) => filteredIds.has(id))),
    [filtered, filteredIds, prefs.bugsSeparate],
  );

  const columnIds = useMemo(() => boardColumnIds(fullLayout.columns), [fullLayout]);

  const groupedLanes = lanesFor(
    shown,
    lanesMode,
    {
      noParent: t("board.lanes.noParent"),
      noTeam: t("board.lanes.noTeam"),
      noStream: t("board.lanes.noStream"),
      noAssignee: t("board.lanes.noAssignee"),
      noTags: t("board.lanes.noTags"),
      noField: (name) => t("board.lanes.noField", { name }),
      hiddenParent: t("board.lanes.hiddenParent"),
      others: t("board.lanes.others"),
      shared: t("board.shared.lane"),
      noCoordinator: t("board.shared.noCoordinator"),
    },
    { filters: board.tqlLanes, hits: data.laneHits },
    fieldName,
  );
  const lanes = groupedLanes.length
    ? groupedLanes
    : [
        {
          id: "all",
          title: "",
          key: null,
          rest: false,
          pinned: null,
          cards: [],
        },
      ];
  const [planning, setPlanning] = useState(personal.backlogOpen || Boolean(params.get("sprint")));
  const filter = useBoardFilter(board.id);
  const errorText = useErrorText();
  const problemText = useTqlProblemText();
  const [refine, setDraft] = useState(data.refine ?? "");
  const setRefine = (value: string) => {
    filter.reset();
    setDraft(value);
  };
  const filterProblem =
    filter.error instanceof ApiError ? (filter.error.problem?.tql as TqlProblem | undefined) : undefined;
  const [copied, setCopied] = useState(false);
  const applyRefine = (event: FormEvent) => {
    event.preventDefault();
    if (filter.isPending) return;
    const q = refine.trim();
    if (q === (data.refine ?? "")) return setPanel(null);
    filter.mutate(q, {
      onSuccess: () => {
        const next = new URLSearchParams(params);
        if (q) next.set("q", q);
        else next.delete("q");
        setParams(next, { replace: true });
        setPanel(null);
      },
    });
  };
  /** Ссылка на доску в этом же состоянии: фильтр, чипы, дорожки, детализация (R-2.18). */
  const copyLink = async () => {
    const link = new URL(window.location.href);
    link.search = writeUrl(params, prefs).toString();
    try {
      await navigator.clipboard.writeText(link.href);
    } catch {
      window.prompt(t("board.copyLink"), link.href);
    }
    setCopied(true);
  };

  // Keyboard moves and backlog drops must still reach columns hidden by the personal filter.
  const moves = useBoardMoves({ board, schemes, shown, columns: fullLayout.columns, columnIds, typeOf, setNotice });
  const {
    drag,
    setDrag,
    over,
    setOver,
    chooser,
    setChooser,
    override,
    setOverride,
    runMove,
    columnName,
    openMoveMenu,
    canDrop,
  } = moves;

  const hideEmpty = Boolean(prefs.hideEmptyColumns && !drag);
  const boardPan = useBoardPan(hideEmpty);
  useBoardViewport(scrollArea, Boolean(drag));
  const layout = useMemo(
    () => (hideEmpty ? populatedBoardLayout(fullLayout, shown, columnIds) : fullLayout),
    [hideEmpty, fullLayout, shown, columnIds],
  );
  const cellCount = (statuses: readonly string[]) => {
    const names = new Set(statuses);
    const counted = prefs.hideEmptyColumns ? shown : cards;
    return new Set(counted.filter((card) => names.has(card.columnKey ?? card.statusName)).map((card) => card.id)).size;
  };

  const inlinePager = compact && layout.rows === 1 && layout.columns.length > 1;
  const trackMin = compact ? "var(--board-compact-width, min(100cqi, 25rem))" : "var(--board-drag-width, 15rem)";
  const tracks = layout.columns.length;
  const grid = {
    gridTemplateColumns: tracks ? `repeat(${tracks}, minmax(${trackMin}, 1fr))` : "none",
    minWidth: `max(100%, calc(${tracks} * ${trackMin} + ${Math.max(tracks - 1, 0)} * var(--column-gap)))`,
  };
  const zoneColors = new Map(board.zones.map((zone) => [zone.id, zone.color]));
  const selectedCreateColumn = fullLayout.columns.find((column) => column.id === createTarget?.columnId);
  const hasLanes = lanes.some((lane) => lane.id !== "all" || lane.title);
  const createButton = (column: BoardColumn, target?: CreationTarget) => (
    <button
      className="board-column-create"
      type="button"
      aria-label={t("board.createIn", {
        zone: target ? `${columnName(column)} · ${target.label}` : columnName(column),
      })}
      aria-haspopup="dialog"
      onClick={() => {
        setPanel(null);
        setCreateTarget({ columnId: column.id, ...(target ? { target } : {}) });
      }}
    >
      <StudioIcon name="Plus" size={19} />
      {target && t("board.create")}
    </button>
  );
  const outcomeLabel = (card: BoardCard, key: string) =>
    typeOf(card.typeId)?.outcomes.find((item) => item.key === key)?.label ?? key;

  // Group labels scroll away. A single row owns the actual column controls and counts.
  const headers = useMemo(() => {
    const groups: typeof layout.cells = [];
    const leaves: typeof layout.cells = [];
    for (const cell of layout.cells) {
      if (layout.columns[cell.col - 1]?.id === cell.id) leaves.push(cell);
      else groups.push(cell);
    }
    // The source is ordered by hierarchy depth. Match keyboard and reading order to the visible columns.
    leaves.sort((a, b) => a.col - b.col);
    return { groups, leaves };
  }, [layout]);
  const headerRow = (leaf: boolean) => (
    <div className={leaf ? "board-head" : "board-groups"} role="row" style={grid}>
      {(leaf ? headers.leaves : headers.groups).map((cell) => {
        const column = layout.columns[cell.col - 1];
        const count = cellCount(cell.statuses);
        const wip = cell.wipLimit ? wipCount(cards, cell.statuses) : 0;
        const overLimit = cell.wipLimit !== null && wip > cell.wipLimit;
        const blocked = Boolean(
          drag &&
            column &&
            layout.columns.slice(cell.col - 1, cell.col - 1 + cell.colSpan).every((item) => !canDrop(item)),
        );
        const blockedTitle =
          blocked && drag
            ? cell.statuses.includes(drag.columnKey ?? drag.statusName)
              ? t("board.autoOrder")
              : t("board.unavailable", { key: drag.key, status: drag.statusName })
            : undefined;
        const unmapped = cell.id === UNMAPPED_ZONE;
        return (
          <div
            className={`board-zone ${overLimit ? "board-zone--over" : ""} ${unmapped ? "board-zone--unmapped" : ""} ${cell.status ? "board-zone--status" : ""} ${blocked ? "board-zone--blocked" : ""}`}
            key={cell.id}
            role="columnheader"
            title={blockedTitle}
            style={{
              gridColumn: `${cell.col} / span ${cell.colSpan}`,
              gridRow: leaf ? 1 : cell.row,
            }}
          >
            <div className="board-zone__content">
              <div className="board-zone__title">
                {cell.expandable ? (
                  <button
                    aria-expanded={!cell.collapsed}
                    aria-label={t(cell.collapsed ? "board.expandZone" : "board.collapseZone", { zone: cell.name })}
                    className="board-zone__toggle"
                    onClick={() => toggleZone(cell.zoneId, cell.collapsed)}
                    type="button"
                  >
                    {cell.collapsed ? (
                      <CaretRight aria-hidden="true" size={14} />
                    ) : (
                      <CaretDown aria-hidden="true" size={14} />
                    )}
                  </button>
                ) : null}
                <span
                  className="board-zone__accent"
                  aria-hidden="true"
                  style={{
                    backgroundColor: zoneColors.get(cell.zoneId) ?? automaticZoneColor(cell.statuses, schemeOptions),
                  }}
                />
                <strong
                  title={
                    unmapped || cell.statuses.includes(cell.name)
                      ? cell.statuses.join(", ")
                      : [cell.name, ...cell.statuses].join(" · ")
                  }
                >
                  {unmapped ? t("board.unmapped") : cell.name}
                </strong>
                {unmapped && !blocked && <span className="visually-hidden">{t("board.unmappedIcon")}</span>}
                <span className="board-zone__count">
                  {cell.wipLimit !== null ? `${wip} / ${cell.wipLimit}` : count}
                </span>
                {inlinePager && leaf && (
                  <ColumnControls area={scrollArea} selected={cell.col - 1} count={layout.columns.length} />
                )}
                {canCreateOnBoard && !hasLanes && !unmapped && column && leaf ? createButton(column) : null}
              </div>
              <ProcessHints
                targets={Object.values(schemes).flatMap((statuses) =>
                  statuses
                    .filter((status) => cell.statuses.includes(status.columnKey ?? status.name))
                    .map((status) => ({ kind: "status" as const, targetId: status.id })),
                )}
              />
              {cell.status && waiting.has(cell.status) ? (
                <span className="board-zone__sub">{t("board.waiting")}</span>
              ) : null}
              {overLimit ? <span className="board-zone__sub">{t("board.wipOver")}</span> : null}
              {unmapped ? (
                <span className="board-zone__sub" title={cell.statuses.join(", ")}>
                  {cell.statuses.join(", ")}
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );

  const displayControls = (
    <BoardDisplayControls cards={cards} prefs={prefs} levels={layout.levels} setPrefs={setPrefs} />
  );

  return (
    <section className={`page board-page${compact ? " board-page--compact" : ""}`} ref={boardArea}>
      <header className="board-heading">
        <h1>{boardName}</h1>
        <BoardHierarchyViews key={board.id} boardId={board.id} canEdit={board.canEdit} onChange={setHierarchy} />
        <BoardSharedFilters
          key={"filters-" + board.id}
          boardId={board.id}
          canEdit={board.canEdit}
          currentQuery={data.refine ?? ""}
          onApply={(query) => {
            filter.mutate(query, {
              onSuccess: () => {
                const next = new URLSearchParams(params);
                if (query) next.set("q", query);
                else next.delete("q");
                setParams(next, { replace: true });
                setRefine(query);
              },
            });
          }}
        />
        <div className="board-heading__actions">
          {board.canEdit && (
            <button
              type="button"
              className="ui-icon-button board-settings-open"
              aria-haspopup="dialog"
              aria-expanded={panel === "settings"}
              aria-label={t("board.settings")}
              title={t("board.settings")}
              onClick={() => setPanel("settings")}
            >
              <StudioIcon name="GearSix" size={19} />
            </button>
          )}
        </div>
      </header>
      <BoardNavigation
        resolveSelection={async () =>
          (
            await api<{ query: string }>(`/api/v1/boards/${encodeURIComponent(board.id)}/selection`, {
              method: "POST",
              body: JSON.stringify({ keys: shown.map((card) => card.key), refine: data.refine ?? "" }),
            })
          ).query
        }
        selectionQuery={(() => {
          try {
            return boardSelectionQuery(
              board.query,
              data.refine ?? "",
              selectionFields.data?.items.map((field) => field.key) ?? [],
              {
                ...(sprintIds !== null ||
                prefs.chipsOff.some((key) => board.chips.some((dim) => key.startsWith(`${dim}:`)))
                  ? { keys: filtered.map((card) => card.key).sort() }
                  : {}),
                queries: board.tqlChips.filter((chip) => tqlOn.includes(chip.id)).map((chip) => chip.query),
              },
            );
          } catch {
            return null;
          }
        })()}
        slug={board.owner.kind === "space" ? board.owner.spaceSlug : undefined}
        panel={panel}
        show={setPanel}
        visible={shown.length}
        total={cards.length}
        filtered={Boolean(data.refine || prefs.chipsOff.length || tqlOn.length || sprintIds)}
        hideEmptyColumns={Boolean(prefs.hideEmptyColumns)}
        planning={planning}
        togglePlanning={() => setPlanning(!planning)}
      />
      {panel === "filters" && (
        <Dialog
          open
          className="board-filter-dialog"
          title={locale === "ru" ? "Фильтры" : "Filters"}
          closeLabel={t("board.close")}
          onClose={() => {
            filter.reset();
            setPanel(null);
          }}
        >
          <div id="board-query-panel">
            <div className="board-query-info">
              {board.query ? (
                <div className="board-filter__field board-filter__query">
                  <span className="board-filter__label">{t("board.filter")}</span>
                  <code className="board-query-value" title={board.query}>
                    {board.query}
                  </code>
                </div>
              ) : null}
              <span className="board-query-value">{t("board.archiveHidden")}</span>
            </div>
            <form className="board-filter board-filter--refine" onSubmit={applyRefine} role="search">
              <label className="board-filter__field board-filter__label board-refine-field" htmlFor="board-refine">
                {t("board.refine")}
                <input
                  className="ui-input board-refine"
                  id="board-refine"
                  aria-invalid={filter.isError || undefined}
                  aria-describedby={filter.isError ? "board-refine-error" : undefined}
                  onChange={(event) => setRefine(event.target.value)}
                  placeholder="priority = Urgent"
                  value={refine}
                />
              </label>
              <Button type="submit" variant="secondary" disabled={filter.isPending}>
                {filter.isPending ? t("common.loading") : t("board.refineApply")}
              </Button>
              {filter.isError && (
                <div id="board-refine-error" role="alert">
                  {filterProblem ? problemText(filterProblem) : errorText(filter.error)}
                </div>
              )}
              <FilterTemplates query={refine} onApply={setRefine} />
              {data.refine ? (
                <Button
                  onClick={() => {
                    setRefine("");
                    const next = new URLSearchParams(params);
                    next.delete("q");
                    setParams(next, { replace: true });
                  }}
                  variant="ghost"
                >
                  {t("board.refineClear")}
                </Button>
              ) : null}
            </form>
            <div className="board-empty-filter">
              <Checkbox
                label={t("board.hideEmptyColumns")}
                aria-describedby="board-empty-filter-hint"
                checked={Boolean(prefs.hideEmptyColumns)}
                onChange={(event) => setPrefs({ hideEmptyColumns: event.target.checked })}
              />
              <p id="board-empty-filter-hint">{t("board.hideEmptyHint")}</p>
            </div>
            <TqlReference />
            <p className="board-hint">{t("board.chipsHint")}</p>
            <BoardFilterChips data={data} prefs={prefs} setPrefs={setPrefs} />
          </div>
        </Dialog>
      )}
      {panel === "view" && (
        <BoardDrawer title={viewLabel} closeLabel={t("board.close")} onClose={() => setPanel(null)}>
          <div className="board-view-panel">
            <label className="board-filter__field board-filter__label" htmlFor="board-lanes">
              {t("board.lanes")}
              <select
                className="board-select"
                id="board-lanes"
                onChange={(event) => setPrefs({ lanes: event.target.value as BoardLanes })}
                value={lanesMode}
              >
                {BOARD_LANES.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`board.lanes.${mode}` as MessageKey)}
                  </option>
                ))}
                {data.dimensions.map((dimension) => (
                  <option key={dimension.key} value={`field:${dimension.key}`}>
                    {t("board.lanes.byField", { name: dimension.name })}
                  </option>
                ))}
              </select>
            </label>

            <BoardOrderControl board={board} />
            {displayControls}
            {!board.canEdit && (
              <Disclosure
                label={locale === "ru" ? "Поля и цвет карточек" : "Card fields and color"}
                className="board-controls-fold"
              >
                <BoardCardSettings value={personal} onChange={setPersonal} />
              </Disclosure>
            )}

            <button
              type="button"
              className="board-view-planning"
              aria-pressed={planning}
              onClick={() => {
                setPlanning(!planning);
                setPanel(null);
              }}
            >
              <StudioIcon name="CalendarBlank" size={18} />
              {locale === "ru" ? "Спринты и бэклог" : "Sprints and backlog"}
              {planning && <StudioIcon name="Check" size={18} />}
            </button>
            {spaceWorkload && <BoardWorkload wip={spaceWorkload} />}
            <div className="board-share-action">
              <Button onClick={() => void copyLink()} variant="secondary">
                <StudioIcon name="Link" size={16} />
                {t("board.copyLink")}
              </Button>
              {copied ? <span role="status">{t("board.linkCopied")}</span> : null}
            </div>
            <MechanicHint
              compact
              id="board"
              example={
                cards[0] ? (
                  <Link to={`/tickets/${cards[0].key}`}>
                    {cards[0].key} · {cards[0].title}
                  </Link>
                ) : undefined
              }
            />
            {workflows.length ? (
              <nav className="board-workflows" aria-label={t("board.workflows")}>
                <span>{t("board.workflows")}</span>
                {workflows.map((workflow) => (
                  <Link key={workflow.id} to={workflow.href}>
                    {workflow.label}
                  </Link>
                ))}
              </nav>
            ) : null}
          </div>
        </BoardDrawer>
      )}
      {spaceWorkload?.banner.length ? <BoardWorkload wip={spaceWorkload} bannerOnly /> : null}
      <div className="board-planning" hidden={!planning} id="board-planning">
        <SprintPanel boardId={board.id} onFilterChange={setSprintIds} />
        <BoardBacklog
          personal={personal}
          boardQuery={[board.query, params.get("q")].filter(Boolean).join(" AND ")}
          onChange={setPersonal}
          cards={cards}
          {...(ownerSpaceId ? { spaceId: ownerSpaceId } : {})}
          onDrag={(card) => {
            setNotice(null);
            setDrag(card);
          }}
          onDragEnd={() => {
            setDrag(null);
            setOver(null);
          }}
          onMove={openMoveMenu}
        />
      </div>
      <div className="board-selection-tools">
        <details
          className="board-package-selection"
          open={packageOpen}
          onToggle={(event) => setPackageOpen(event.currentTarget.open)}
        >
          <summary>
            {locale === "ru" ? "Выбор карточек" : "Select tickets"}
            <span className="board-package-selection__count" aria-live="polite">
              {packageSelection.all
                ? locale === "ru"
                  ? `Все по фильтру · исключено ${packageSelection.excluded.length}`
                  : `All matching · ${packageSelection.excluded.length} excluded`
                : `${selectedKeys.length}`}
            </span>
          </summary>
          <div className="board-package-selection__body">
            {filtered.some(selectable) || selectedKeys.length || packageSelection.all ? (
              <PackageSelectionBar
                selection={packageSelection}
                pageKeys={shown.filter(selectable).map((card) => card.key)}
                queryAvailable={packageQuery !== undefined}
              />
            ) : null}
            <BulkActions
              keys={selectedKeys}
              query={packageQuery}
              selectionOverride={packageSelection.selection}
              parent
              onClear={packageSelection.clear}
            />
          </div>
        </details>
        {compact && !inlinePager && <ColumnPager area={scrollArea} count={layout.columns.length} />}
      </div>
      {board.canEdit && panel === "settings" ? (
        <BoardDrawer
          title={t("board.settings")}
          closeLabel={t("board.close")}
          onClose={() => (settingsClose.current ? settingsClose.current() : setPanel(null))}
        >
          <BoardSettings
            registerCloseGuard={(handler) => {
              settingsClose.current = handler;
            }}
            data={data}
            personal={personal}
            onPersonalChange={setPersonal}
            onClose={() => setPanel(null)}
          />
        </BoardDrawer>
      ) : null}
      {board.kind === "mine" && personalRework.isError ? (
        <ErrorState error={personalRework.error} onRetry={() => void personalRework.refetch()} />
      ) : null}
      {board.kind === "mine" && personalRework.data?.items.length ? (
        <section aria-label={t("board.rework.personal")} className="board-personal-rework">
          <h2>
            {t("board.rework.personal")} · {personalRework.data.items.length}
          </h2>
          {personalRework.data.items.map((bug) => (
            <PersonalReworkRow bug={bug} key={bug.ticket.id} />
          ))}
        </section>
      ) : null}

      {notice ? (
        <div
          className={`board-notice board-notice--${notice.tone}`}
          role={notice.tone === "danger" ? "alert" : "status"}
        >
          {notice.tone === "danger" ? <Warning aria-hidden="true" size={18} /> : null}
          <div>
            <p>{notice.text}</p>
            {notice.items?.length ? (
              <ul>
                {notice.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
            {notice.link ? (
              <Link className="link-action" to={notice.link}>
                {t("board.openTicket")}
              </Link>
            ) : null}
          </div>
          <button
            aria-label={t("common.dismiss")}
            className="ui-icon-button"
            onClick={() => setNotice(null)}
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
      ) : null}

      {layout.unmapped.length ? (
        <details className="board-unmapped-note">
          <summary>
            <Warning aria-hidden="true" size={16} />
            {t("board.unmappedSummary", { count: layout.unmapped.length })}
          </summary>
          <p>{t("board.unmappedWarning", { statuses: layout.unmapped.join(", ") })}</p>
        </details>
      ) : null}

      {data.hiddenDone || data.overflow ? (
        <p className="board-hint board-result-hint">
          {data.hiddenDone ? t("board.hiddenDone", { count: data.hiddenDone, days: board.doneDays }) : ""}
          {data.overflow ? ` ${t("board.overflow", { count: data.overflow })}` : ""}
        </p>
      ) : null}

      <div
        className="board-scroll"
        ref={scrollArea}
        style={hideEmpty && !compact && tracks ? { maxWidth: `min(100%, ${tracks * 24}rem)` } : undefined}
        {...boardPan}
      >
        {headers.groups.length > 0 && headerRow(false)}
        {headerRow(true)}

        {shown.length === 0 ? (
          <div className="board-empty" data-testid="onboarding-board-empty">
            <p>{t(cards.length ? "board.allHidden" : "board.empty")}</p>
            {hideEmpty ? (
              <Button variant="secondary" onClick={() => setPrefs({ hideEmptyColumns: false })}>
                {t("board.showAllColumns")}
              </Button>
            ) : (
              <p>{canCreateOnBoard ? onboardingText.boardEmptyCreate : onboardingText.boardEmptyRead}</p>
            )}
            {!canCreateOnBoard ? (
              <Link className="link-action" to="/search">
                {onboardingText.openSearch}
              </Link>
            ) : null}
          </div>
        ) : null}

        {(tracks ? lanes : []).map((lane) => (
          <BoardLane
            key={lane.id}
            lane={lane}
            name={boardName}
            mode={lanesMode}
            prefs={prefs}
            setPrefs={setPrefs}
            columns={layout.columns}
            columnIds={columnIds}
            grid={grid}
            moves={moves}
            createButton={canCreateOnBoard ? createButton : undefined}
            renderCard={({ card, repeat }, column) => (
              <CardView
                card={card}
                selected={packageSelection.selected(card.key)}
                onSelect={selectable(card) ? () => packageSelection.toggle(card.key) : undefined}
                personal={personal}
                density={prefs.density}
                dragging={drag?.id === card.id}
                placement={
                  over?.column === column.id && over.lane === lane.id && over.key === card.key && drag?.id !== card.id
                    ? over.placement
                    : undefined
                }
                key={`${lane.id}:${card.id}`}
                onDragEnd={() => {
                  setDrag(null);
                  setOver(null);
                }}
                onDragStart={() => {
                  setNotice(null);
                  setDrag(card);
                }}
                onMove={(anchor) =>
                  openMoveMenu(
                    card,
                    anchor,
                    lane.cards.map((entry) => entry.card),
                  )
                }
                outcomeLabel={(key) => outcomeLabel(card, key)}
                repeat={repeat}
                showStatus={column.statuses.length > 1}
                typeName={typeOf(card.typeId)?.name ?? ""}
                typeMark={typeOf(card.typeId)}
                locale={locale}
                overload={
                  card.countsLoad
                    ? card.assignees.flatMap((person) => {
                        const load = overloaded.get(person.id);
                        return load ? [load] : [];
                      })
                    : []
                }
                reworkBugs={
                  prefs.bugsSeparate
                    ? []
                    : (card.rework?.bugs.filter(
                        (bug) => bug.decision === "before_acceptance" && filteredIds.has(bug.id),
                      ) ?? [])
                }
              />
            )}
          />
        ))}
      </div>

      {moves.contextual ? (
        <BoardTransitionDialog
          key={`${moves.contextual.card.key}:${moves.contextual.choice.status.id}`}
          card={moves.contextual.card}
          choice={moves.contextual.choice}
          pending={moves.movePending}
          blockers={moves.contextual.blockers}
          onClose={() => moves.setContextual(null)}
          onSubmit={(card, changes) =>
            runMove(card, moves.contextual!.choice, moves.contextual!.beforeKey, undefined, changes)
          }
        />
      ) : null}
      {override ? (
        <WipExceptionDialog
          onClose={() => setOverride(null)}
          onConfirm={(reason) => runMove(override.card, override.choice, override.beforeKey, reason, override.changes)}
        />
      ) : null}
      {chooser ? (
        <StatusChooser
          chooser={chooser}
          feedback={(choice) => moves.choiceFeedback(chooser.card, choice)}
          onShift={moves.moveAdjacent}
          onChoose={(choice) => runMove(chooser.card, choice, chooser.beforeKey)}
          onClose={() => setChooser(null)}
          outcomeLabel={(key) => outcomeLabel(chooser.card, key)}
          waitingLabel={t("board.waiting")}
        />
      ) : null}
      {selectedCreateColumn && canCreateOnBoard ? (
        <CreateOnBoard
          zones={board.zones}
          boardId={board.id}
          columns={fullLayout.columns}
          column={selectedCreateColumn}
          target={createTarget?.target}
          key={selectedCreateColumn.id}
          ownerSpaceId={ownerSpaceId}
          spaces={allowed}
          onClose={() => setCreateTarget(null)}
          onDone={setNotice}
        />
      ) : null}
    </section>
  );
}
