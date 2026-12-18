import { BoardCardSettings } from "./BoardCardSettings";
import { BoardBacklog } from "./BoardBacklog";
import { cardAccent, useBoardPersonal, type BoardPersonal } from "./board-personal";
import { SprintPanel } from "./SprintPanel";
import "./board-personal.css";
import { FilterTemplates } from "../search/FilterTemplates";
import { CreateTicketDescription, DESCRIPTION_LIMIT } from "../tickets/CreateTicketDescription";
import { Disclosure, CreateRecordForm, OptionPicker, useRecordSubmission } from "@yourworkspace/ui";
import { TicketTypeSelect } from "../tickets/TicketTypeSelect";
import { ParentSuggestions, useParentSuggestions } from "../tickets/ParentSuggestions";
import { ProcessHints } from "../onboarding/ProcessHints";
import { MechanicHint, useOnboardingCopy } from "../onboarding/MechanicHint";
import {
  SlidersHorizontal,
  ArrowsOutCardinal,
  LinkSimple,
  PushPin,
  CalendarBlank,
  Clock,
  CaretDown,
  CaretRight,
  GearSix,
  LockSimple,
  Plus,
  Warning,
  X,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  BOARD_LANES,
  CHIP_NONE,
  isBoardLanes,
  CARD_DENSITIES,
  CANCELLED_OUTCOME,
  DETAIL_LEVELS,
  UNMAPPED_ZONE,
  boardLayout,
  compareCards,
  dropOptions,
  wipCount,
  type BoardCreateTicketInput,
  type BoardCard,
  type BoardColumn,
  type BoardLanes,
  type BoardPrefs,
  type BoardReworkBug,
  type BoardStatusOption,
  type BoardWip,
  type PersonLoad,
  type CardDensity,
  type DetailLevel,
  type ReworkBug,
} from "@yourtask/contracts";
import { useBoard, useCreateOnBoard, useMoveCard, useSavePrefs, type LoadedBoard } from "../../api/boards";
import { ApiError } from "../../api/client";
import { useMyRework, useReworkAction } from "../../api/rework";
import { useFields, useMe, useScheme, useSpaces, useTicketTypes } from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { Button, Dialog } from "@yourworkspace/ui";
import { Badge, Input } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { useErrorText } from "../directory/shared";
import { TypeMark } from "../setup/shared";
import { BulkActions } from "../tickets/BulkActions";
import { BoardSettings } from "./BoardSettings";
import { BoardDrawer, BoardViewTools, useCompactBoard } from "./BoardDrawer";
import { WipExceptionDialog } from "./WipExceptionDialog";
import { lanesFor, valuesOf } from "./lanes";
import "./board-create.css";
import "./board-rework.css";
import "./board-shared.css";
import "./board-wip.css";
import "@yourworkspace/tokens/styles.css";
import "@yourworkspace/ui/styles.css";
import "./board-sdk.css";
import "./board-mobile.css";

/**
 * Доска (R-2.18, R-2.19; YT-16): базовый фильтр TQL, колонки-зоны с деревом и детализацией 1 / 2 / 3,
 * дорожки, чипы, перетаскивание за всю карточку с выбором статуса, три плотности, живые изменения.
 * Детализация, свёрнутые зоны и уровни, плотность и чипы — личные настройки и часть адреса.
 */
export function BoardPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const board = useBoard(id, params.get("q") ?? "");
  if (board.isPending) return <Loading />;
  if (board.isError) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  return <BoardScreen data={board.data} />;
}

interface Choice {
  column: BoardColumn;
  status: BoardStatusOption;
  outcome?: string;
}

interface Chooser {
  card: BoardCard;
  title: string;
  choices: Choice[];
  beforeKey: string | null;
  x: number;
  y: number;
}

type NoticeState = { tone: "danger" | "success" | "info"; text: string; items?: string[]; link?: string } | null;

/** Состояние доски в адресе (R-2.18): по ссылке другой видит то же самое в пределах своих прав. */
function readUrl(prefs: BoardPrefs, params: URLSearchParams): BoardPrefs {
  const detail = Number(params.get("detail"));
  const lanes = params.get("lanes");
  const density = params.get("density");
  const off = params.get("off");
  const collapsed = params.get("collapsed");
  const expanded = params.get("expanded");
  const hidden = params.get("hide");
  const on = params.get("on");
  const lanesCollapsed = params.get("lc");
  const bugsSeparate = params.get("bugs");
  return {
    ...prefs,
    ...((DETAIL_LEVELS as readonly number[]).includes(detail) ? { detail: detail as DetailLevel } : {}),
    ...(lanes && isBoardLanes(lanes) ? { lanes } : {}),
    ...(density && (CARD_DENSITIES as readonly string[]).includes(density) ? { density: density as CardDensity } : {}),
    ...(off !== null ? { chipsOff: off ? off.split(",") : [] } : {}),
    ...(collapsed !== null ? { collapsed: collapsed ? collapsed.split(",") : [] } : {}),
    ...(expanded !== null ? { expanded: expanded ? expanded.split(",") : [] } : {}),
    ...(hidden !== null ? { hiddenLevels: hidden ? hidden.split(",").map(Number).filter(Boolean) : [] } : {}),
    ...(on !== null ? { tqlOn: on ? on.split(",") : [] } : {}),
    ...(lanesCollapsed !== null ? { lanesCollapsed: lanesCollapsed ? lanesCollapsed.split(",") : [] } : {}),
    ...(bugsSeparate !== null ? { bugsSeparate: bugsSeparate === "1" } : {}),
  };
}

function writeUrl(params: URLSearchParams, prefs: BoardPrefs) {
  const next = new URLSearchParams(params);
  next.set("detail", String(prefs.detail));
  next.set("density", prefs.density);
  if (prefs.lanes) next.set("lanes", prefs.lanes);
  else next.delete("lanes");
  next.set("off", prefs.chipsOff.join(","));
  next.set("collapsed", prefs.collapsed.join(","));
  next.set("expanded", (prefs.expanded ?? []).join(","));
  next.set("hide", prefs.hiddenLevels.join(","));
  next.set("on", prefs.tqlOn.join(","));
  next.set("lc", prefs.lanesCollapsed.join(","));
  next.set("bugs", prefs.bugsSeparate ? "1" : "0");
  return next;
}

function BoardScreen({ data }: { data: LoadedBoard }) {
  const onboardingText = useOnboardingCopy();
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const types = useTicketTypes();
  const fields = useFields();
  const me = useMe().data;
  const readOnly = me?.lens?.kind === "person";
  const { board, cards, schemes } = data;
  const [personal, setPersonal] = useBoardPersonal(me?.user.id ?? "anonymous", board.id);
  const [sprintIds, setSprintIds] = useState<string[] | null>(null);
  const personalRework = useMyRework(board.kind === "mine");
  const spaces = useSpaces();
  const ownerSpaceId = board.owner.kind === "space" ? board.owner.spaceId : null;
  const ownerSpace = ownerSpaceId ? spaces.data?.items.find((space) => space.id === ownerSpaceId) : null;
  const canCreateOnBoard =
    !readOnly &&
    (board.owner.kind === "space"
      ? Boolean(ownerSpace?.rights.includes("create"))
      : Boolean(spaces.data?.items.some((space) => space.rights.includes("create"))));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectable = (card: BoardCard) =>
    !readOnly && Boolean(spaces.data?.items.find((space) => space.id === card.spaceId)?.rights.includes("bulk"));
  const selectedKeys = cards.filter((card) => selected.has(card.key) && selectable(card)).map((card) => card.key);
  const [params, setParams] = useSearchParams();
  const prefs = useMemo(() => readUrl(data.prefs, params), [data.prefs, params]);
  const savePrefs = useSavePrefs(board.id);
  const move = useMoveCard(board.id);
  const [drag, setDrag] = useState<BoardCard | null>(null);
  const [over, setOver] = useState<{ column: string; before: string | null } | null>(null);
  const [chooser, setChooser] = useState<Chooser | null>(null);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [override, setOverride] = useState<{
    card: BoardCard;
    choice: Choice;
    beforeKey: string | null;
  } | null>(null);
  const spaceWorkload = board.owner.kind === "space" ? data.wip : undefined;
  const overloaded = useMemo(
    () => new Map(spaceWorkload?.panel.filter((item) => item.level === "over").map((item) => [item.person.id, item])),
    [spaceWorkload],
  );
  const [panel, setPanel] = useState<"settings" | "view" | null>(null);
  const boardArea = useRef<HTMLElement>(null);
  const compact = useCompactBoard(boardArea);
  const viewLabel = locale === "en" ? "View & filters" : "Вид и фильтры";
  const settingsClose = useRef<null | (() => void)>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const [createColumn, setCreateColumn] = useState<string | null>(null);

  // Адрес меняется в переходе (startTransition), поэтому два быстрых клика подряд видели бы старое состояние:
  // копим последнее записанное и сбрасываем, когда адрес догнал.
  const pending = useRef<BoardPrefs | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [prefs]);
  const setPrefs = (patch: Partial<BoardPrefs>) => {
    const next = { ...(pending.current ?? prefs), ...patch };
    pending.current = next;
    if (!readOnly) savePrefs.mutate(next);
    setParams((current) => writeUrl(current, next), { replace: true });
  };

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

  const layout = useMemo(
    () => boardLayout(board.zones, prefs, [...new Set(cards.map((card) => card.statusName))]),
    [board.zones, prefs, cards],
  );
  const waiting = useMemo(
    () => new Set(Object.values(schemes).flatMap((list) => list.filter((s) => s.waiting).map((s) => s.name))),
    [schemes],
  );

  const fieldName = (key: string) => data.dimensions.find((item) => item.key === key)?.name ?? key;
  const dimLabel = (dim: string) =>
    dim.startsWith("field:") ? `${fieldName(dim.slice(6))}:` : t(`board.chips.${dim}` as MessageKey);

  /**
   * Чипы — быстрые фильтры над доской (R-2.18): команды, стримы, типы, исполнители, теги, любое измерение и «Без …».
   * Выключенный скрывает карточки, доска и счётчики не меняются. Состояние — личное и в адресе.
   */
  const chipGroups = useMemo(() => {
    const groups: { dim: string; label: string; values: { id: string; name: string }[] }[] = [];
    for (const dim of board.chips) {
      const values = new Map<string, string>();
      let empty = false;
      for (const card of cards) {
        const list =
          dim === "type" ? [{ id: card.typeId, title: typeOf(card.typeId)?.name ?? card.typeId }] : valuesOf(card, dim);
        if (!list.length) empty = true;
        list.forEach((value) => values.set(value.id, value.title));
      }
      const sorted = [...values].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
      if (empty && dim !== "type") sorted.push({ id: CHIP_NONE, name: t("board.chips.none") });
      groups.push({ dim, label: dimLabel(dim), values: sorted });
    }
    return groups;
  }, [board.chips, cards, types.data, data.dimensions, t]);
  const off = new Set(prefs.chipsOff);
  const tqlOn = prefs.tqlOn.filter((id) => board.tqlChips.some((chip) => chip.id === id));
  const filtered = useMemo(() => {
    const offSet = new Set(prefs.chipsOff);
    // Выключен каждый из значений карточки — скрыта; без значения — по чипу «Без …».
    const hidden = (dim: string, ids: string[]) =>
      ids.length ? ids.every((id) => offSet.has(`${dim}:${id}`)) : offSet.has(`${dim}:${CHIP_NONE}`);
    const onSets = tqlOn.map((id) => new Set(data.chipHits[id] ?? []));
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
  }, [cards, prefs.chipsOff, tqlOn.join(","), board.sort, board.chips, data.chipHits, sprintIds]);
  const filteredIds = useMemo(() => new Set(filtered.map((card) => card.id)), [filtered]);
  const shown = useMemo(
    () =>
      prefs.bugsSeparate
        ? filtered
        : filtered.filter((card) => !card.reworkStoryIds?.some((id) => filteredIds.has(id))),
    [filtered, filteredIds, prefs.bugsSeparate],
  );

  /** Колонка карточки: первая колонка, где есть её статус. */
  const columnIndex = useMemo(() => {
    const map = new Map<string, number>();
    layout.columns.forEach((column, index) =>
      column.statuses.forEach((status) => {
        if (!map.has(status)) map.set(status, index);
      }),
    );
    return map;
  }, [layout]);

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
  const [refine, setRefine] = useState(data.refine ?? "");
  const [copied, setCopied] = useState(false);
  const applyRefine = (event: FormEvent) => {
    event.preventDefault();
    const next = new URLSearchParams(params);
    if (refine.trim()) next.set("q", refine.trim());
    else next.delete("q");
    setParams(next, { replace: true });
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

  /** Все статусы в зоне, что подходят типу; завершённые — с исходом (кроме отмены: она с причиной). */
  const choicesFor = (card: BoardCard, column: BoardColumn): Choice[] =>
    dropOptions(column, schemes[card.scheme] ?? []).flatMap((status) =>
      status.category === "done"
        ? status.outcomes.filter((outcome) => outcome !== "cancelled").map((outcome) => ({ column, status, outcome }))
        : [{ column, status }],
    );

  /** Новый ручной порядок колонки: карточка встаёт перед beforeKey (или в конец). */
  const orderFor = (card: BoardCard, column: BoardColumn, beforeKey: string | null) => {
    const names = new Set(column.statuses);
    const keys = shown.filter((item) => names.has(item.statusName) && item.id !== card.id).map((item) => item.key);
    const at = beforeKey ? keys.indexOf(beforeKey) : -1;
    keys.splice(at < 0 ? keys.length : at, 0, card.key);
    return [...new Set(keys)];
  };

  const runMove = (card: BoardCard, choice: Choice, beforeKey: string | null, reason?: string) => {
    setChooser(null);
    setOverride(null);
    setNotice(null);
    const order = board.sort === "manual" ? orderFor(card, choice.column, beforeKey) : undefined;
    if (choice.status.id === card.statusId && !choice.outcome && !order) return;
    move.mutate(
      {
        key: card.key,
        version: card.version,
        zoneId: choice.column.zoneId,
        statusId: choice.status.id,
        ...(choice.outcome ? { outcome: choice.outcome } : {}),
        ...(order ? { order } : {}),
        ...(reason ? { wipOverride: { reason } } : {}),
      },
      {
        onError: (error) => {
          if (error instanceof ApiError && error.code === "wip_blocked") {
            const details = error.problem?.wip;
            if (details?.canOverride) {
              setOverride({ card, choice, beforeKey });
            } else {
              setNotice({ tone: "danger", text: t("board.wip.blocked") });
            }
          } else if (error instanceof ApiError && error.code === "transition_blocked") {
            setNotice({
              tone: "danger",
              text: t("board.blocked", { key: card.key, status: choice.status.name }),
              // Что заполнить — тем же языком, что в карточке тикета.
              items: (error.problem?.errors ?? []).map((item) =>
                item.field.startsWith("values.")
                  ? t("ticket.req.field", {
                      name:
                        fields.data?.items.find((field) => field.key === item.field.slice(7))?.name ??
                        item.field.slice(7),
                    })
                  : item.field.startsWith("people.")
                    ? t(`ticket.req.people.${item.field.slice(7)}` as MessageKey)
                    : [
                          "description",
                          "checklist_done",
                          "checklist_present",
                          "goal_or_milestone",
                          "tester_if_required",
                          "no_blocking_bugs",
                          "bug_report",
                          "comment.assignees",
                          "comment.tester",
                        ].includes(item.field)
                      ? t(`ticket.req.${item.field}` as MessageKey)
                      : item.message,
              ),
              link: `/tickets/${card.key}`,
            });
          } else if (error instanceof ApiError && error.code === "version_conflict") {
            setNotice({ tone: "danger", text: t("board.conflict", { key: card.key }) });
          } else {
            setNotice({ tone: "danger", text: errorText(error) });
          }
        },
      },
    );
  };

  const columnName = (column: BoardColumn) =>
    column.status
      ? `${board.zones.find((zone) => zone.id === column.zoneId)?.name ?? ""} · ${column.status}`
      : column.name;

  /** Бросили в колонку: нет статусов для типа — причина; один — сразу; несколько — выбор на месте. */
  const dropInto = (card: BoardCard, column: BoardColumn, beforeKey: string | null, x: number, y: number) => {
    if (column.id === UNMAPPED_ZONE) {
      setNotice({ tone: "info", text: t("board.toUnmapped") });
      return;
    }
    const choices = choicesFor(card, column);
    const typeName = typeOf(card.typeId)?.name ?? "";
    if (!choices.length) {
      setNotice({
        tone: "danger",
        text: t("board.notForType", { type: typeName, zone: columnName(column), statuses: column.statuses.join(", ") }),
      });
      return;
    }
    const here = choices.find((choice) => choice.status.id === card.statusId);
    if (here && columnIndex.get(card.statusName) === layout.columns.indexOf(column)) {
      runMove(card, here, beforeKey);
      return;
    }
    if (choices.length === 1) {
      runMove(card, choices[0] as Choice, beforeKey);
      return;
    }
    setChooser({ card, title: t("board.chooseIn", { zone: columnName(column) }), choices, beforeKey, x, y });
  };

  /** «Переместить» с клавиатуры: все колонки, куда этому типу можно. */
  const openMoveMenu = (card: BoardCard, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const choices = layout.columns
      .filter((column) => column.id !== UNMAPPED_ZONE)
      .flatMap((column) => choicesFor(card, column))
      .filter(
        (choice, index, all) =>
          choice.status.id !== card.statusId &&
          all.findIndex((item) => item.status.id === choice.status.id && item.outcome === choice.outcome) === index,
      );
    setChooser({
      card,
      title: t("board.moveTo", { key: card.key }),
      choices,
      beforeKey: null,
      x: rect.left,
      y: rect.bottom + 4,
    });
  };

  const onCellDrop = (event: DragEvent, column: BoardColumn) => {
    event.preventDefault();
    const card = drag;
    const before = over?.column === column.id ? over.before : null;
    setDrag(null);
    setOver(null);
    if (!card) return;
    dropInto(card, column, before, event.clientX, event.clientY);
  };

  const canDrop = (column: BoardColumn) =>
    drag ? column.id !== UNMAPPED_ZONE && choicesFor(drag, column).length > 0 : true;

  const cellCount = (statuses: readonly string[]) => {
    const names = new Set(statuses);
    return new Set(cards.filter((card) => names.has(card.statusName)).map((card) => card.id)).size;
  };

  const toggleZone = (zoneId: string, isCollapsed: boolean) => {
    const current = pending.current ?? prefs;
    setPrefs({
      collapsed: isCollapsed
        ? current.collapsed.filter((id) => id !== zoneId)
        : [...new Set([...current.collapsed, zoneId])],
      expanded: isCollapsed
        ? [...new Set([...(current.expanded ?? []), zoneId])]
        : (current.expanded ?? []).filter((id) => id !== zoneId),
    });
  };

  const grid = {
    gridTemplateColumns: `repeat(${layout.columns.length}, minmax(${compact ? "min(80vw, 24rem)" : "13.5rem"}, 1fr))`,
  };
  const composerLaneId = lanes.find((lane) => !prefs.lanesCollapsed.includes(lane.id))?.id;
  function createHere() {
    const area = scrollArea.current;
    const columns = layout.columns;
    const firstCell = area?.querySelector<HTMLElement>(".board-head");
    const width = (firstCell?.scrollWidth ?? 0) / columns.length;
    const index = width && area ? Math.round(area.scrollLeft / width) : 0;
    const current = columns[index];
    const target = current && current.id !== UNMAPPED_ZONE ? current : columns.find((c) => c.id !== UNMAPPED_ZONE);
    if (target) setCreateColumn(target.id);
  }
  const selectedCreateColumn = layout.columns.find((column) => column.id === createColumn);
  const createButton = (column: BoardColumn) => (
    <button
      className="board-column-create"
      type="button"
      aria-label={t("board.createIn", { zone: columnName(column) })}
      aria-haspopup="dialog"
      onClick={() => {
        setPanel(null);
        setCreateColumn(column.id);
      }}
    >
      <Plus aria-hidden="true" size={16} />
      {t("board.create")}
    </button>
  );
  const outcomeLabel = (card: BoardCard, key: string) =>
    typeOf(card.typeId)?.outcomes.find((item) => item.key === key)?.label ?? key;

  const displayControls = (
    <div className="board-controls">
      {cards.some((card) => card.rework || card.reworkStoryIds?.length) ? (
        <button
          aria-pressed={Boolean(prefs.bugsSeparate)}
          className={`board-chip ${prefs.bugsSeparate ? "is-on" : ""}`}
          onClick={() => setPrefs({ bugsSeparate: !prefs.bugsSeparate })}
          type="button"
        >
          {t("board.rework.separate")}
        </button>
      ) : null}
      {cards.some(selectable) ? (
        <label className="bulk-bar__all">
          <input
            type="checkbox"
            checked={
              cards.filter(selectable).length > 0 && cards.filter(selectable).every((card) => selected.has(card.key))
            }
            onChange={(event) =>
              setSelected(event.target.checked ? new Set(cards.filter(selectable).map((card) => card.key)) : new Set())
            }
          />
          {t("bulk.selectAll")}
        </label>
      ) : null}
      <div aria-label={t("board.detail")} className="board-segment" role="group">
        <span className="board-filter__label">{t("board.detail")}</span>
        {DETAIL_LEVELS.map((level) => (
          <button
            aria-pressed={prefs.detail === level}
            className={`board-segment__item ${prefs.detail === level ? "is-on" : ""}`}
            key={level}
            onClick={() => setPrefs({ detail: level, expanded: [] })}
            type="button"
          >
            {level}
          </button>
        ))}
      </div>
      {layout.levels.length > 1
        ? layout.levels.map((level) => {
            const hidden = prefs.hiddenLevels.includes(level);
            const lastVisible = !hidden && layout.levels.filter((l) => !prefs.hiddenLevels.includes(l)).length === 1;
            return (
              <Button
                aria-pressed={hidden}
                disabled={lastVisible}
                key={level}
                onClick={() =>
                  setPrefs({
                    hiddenLevels: hidden
                      ? prefs.hiddenLevels.filter((item) => item !== level)
                      : [...prefs.hiddenLevels, level],
                  })
                }
                variant="ghost"
              >
                {t(hidden ? "board.showLevel" : "board.hideLevel", { level })}
              </Button>
            );
          })
        : null}
      <label className="board-filter__field board-filter__label" htmlFor="board-density">
        {t("board.density")}
        <select
          className="board-select"
          id="board-density"
          onChange={(event) => setPrefs({ density: event.target.value as CardDensity })}
          value={prefs.density}
        >
          {CARD_DENSITIES.map((density) => (
            <option key={density} value={density}>
              {t(`board.density.${density}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
  return (
    <section className={`page board-page${compact ? " board-page--compact" : ""}`} ref={boardArea}>
      <nav aria-label={t("board.breadcrumbs")} className="board-crumbs">
        {board.owner.kind === "space" ? (
          <Link className="board-crumbs__owner" to={`/spaces/${board.owner.spaceSlug}`}>
            {board.owner.spaceName}
          </Link>
        ) : (
          <span className="board-crumbs__owner">{t("boards.personal")}</span>
        )}
        <span className="board-crumbs__separator" aria-hidden="true">
          {" "}
          ›{" "}
        </span>
        <Link to="/boards">{t("boards.title")}</Link>
        <span className="board-visible-count">
          {shown.length} / {cards.length}
        </span>
      </nav>
      <header className="board-heading">
        <h1>{boardName}</h1>
        <div className="board-heading__actions">
          {compact ? (
            <Button
              aria-haspopup="dialog"
              data-tour-view=""
              aria-expanded={panel === "view"}
              onClick={() => setPanel("view")}
              variant="secondary"
            >
              <SlidersHorizontal aria-hidden="true" size={18} />
              {viewLabel}
            </Button>
          ) : null}
          {compact && canCreateOnBoard && layout.columns.some((c) => c.id !== UNMAPPED_ZONE) ? (
            <Button aria-haspopup="dialog" onClick={createHere}>
              <Plus aria-hidden="true" size={17} />
              {t("board.create")}
            </Button>
          ) : null}
          {!readOnly && board.canEdit ? (
            <Button
              aria-haspopup="dialog"
              aria-expanded={panel === "settings"}
              aria-label={t("board.settings")}
              title={t("board.settings")}
              onClick={() => setPanel(panel === "settings" ? null : "settings")}
              variant="secondary"
            >
              <GearSix aria-hidden="true" size={18} />
              {!compact && t("board.settings")}
            </Button>
          ) : null}
        </div>
      </header>

      <BoardViewTools
        compact={compact}
        open={panel === "view"}
        title={viewLabel}
        closeLabel={t("board.close")}
        onClose={() => setPanel(null)}
      >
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
        {spaceWorkload ? <BoardWorkload wip={spaceWorkload} /> : null}
        <div className="board-toolbar" data-onboarding-anchor="board">
          <div className="board-filter board-filter--base">
            {board.query ? (
              <div className="board-filter__field board-filter__query">
                <span className="board-filter__label">{t("board.filter")}</span>
                <code className="board-chip board-chip--static" title={board.query}>
                  {board.query}
                </code>
              </div>
            ) : null}
            <span className="board-chip board-chip--static">{t("board.archiveHidden")}</span>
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
            <Button onClick={() => void copyLink()} variant="secondary">
              <LinkSimple aria-hidden="true" size={16} />
              {t("board.copyLink")}
            </Button>
            {copied ? <span role="status">{t("board.linkCopied")}</span> : null}
          </div>
          <form className="board-filter board-filter--refine" onSubmit={applyRefine} role="search">
            <label className="board-filter__field board-filter__label board-refine-field" htmlFor="board-refine">
              {t("board.refine")}
              <input
                className="ui-input board-refine"
                id="board-refine"
                onChange={(event) => setRefine(event.target.value)}
                placeholder="priority = Urgent"
                value={refine}
              />
            </label>
            <Button type="submit" variant="secondary">
              {t("board.refineApply")}
            </Button>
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
        </div>

        {chipGroups.some((group) => group.values.length) || board.tqlChips.length ? (
          <div className="board-filter">
            {chipGroups.map((group) =>
              group.values.length ? (
                <div aria-label={group.label} className="board-chips" key={group.dim} role="group">
                  <span className="board-filter__label">{group.label}</span>
                  {group.values.map((value) => {
                    const id = `${group.dim}:${value.id}`;
                    const on = !off.has(id);
                    return (
                      <button
                        aria-pressed={on}
                        className={`board-chip ${on ? "is-on" : ""}`}
                        key={id}
                        onClick={() =>
                          setPrefs({
                            chipsOff: on ? [...prefs.chipsOff, id] : prefs.chipsOff.filter((item) => item !== id),
                          })
                        }
                        type="button"
                      >
                        {value.name}
                      </button>
                    );
                  })}
                </div>
              ) : null,
            )}
            {board.tqlChips.length ? (
              <div aria-label={t("board.chips.more")} className="board-chips" role="group">
                <span className="board-filter__label">{t("board.chips.more")}</span>
                {board.tqlChips.map((chip) => {
                  const on = tqlOn.includes(chip.id);
                  return (
                    <button
                      aria-pressed={on}
                      className={`board-chip board-chip--filter ${on ? "is-on" : ""}`}
                      key={chip.id}
                      onClick={() =>
                        setPrefs({ tqlOn: on ? prefs.tqlOn.filter((id) => id !== chip.id) : [...prefs.tqlOn, chip.id] })
                      }
                      title={chip.query}
                      type="button"
                    >
                      {chip.name}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <span className="board-hint">{t("board.chipsHint")}</span>
          </div>
        ) : null}

        {compact ? (
          <Disclosure label={locale === "ru" ? "Отображение карточек" : "Card display"} className="board-controls-fold">
            {displayControls}
          </Disclosure>
        ) : (
          displayControls
        )}
        {!readOnly && !board.canEdit && (
          <Disclosure
            label={locale === "ru" ? "Поля и цвет карточек" : "Card fields and color"}
            className="board-controls-fold"
          >
            <BoardCardSettings value={personal} onChange={setPersonal} />
          </Disclosure>
        )}
      </BoardViewTools>
      <div className="board-planning">
        <SprintPanel boardId={board.id} onFilterChange={setSprintIds} />
        <BoardBacklog
          personal={personal}
          boardQuery={[board.query, params.get("q")].filter(Boolean).join(" AND ")}
          onChange={setPersonal}
          cards={cards}
          {...(ownerSpaceId ? { spaceId: ownerSpaceId } : {})}
          readOnly={Boolean(readOnly)}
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
      <BulkActions keys={selectedKeys} parent onClear={() => setSelected(new Set())} />
      {!readOnly && board.canEdit && panel === "settings" ? (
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
            <PersonalReworkRow bug={readOnly ? { ...bug, canFix: false } : bug} key={bug.ticket.id} />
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
        <div className="board-notice board-notice--warning" role="status">
          <Warning aria-hidden="true" size={18} />
          <p>{t("board.unmappedWarning", { statuses: layout.unmapped.join(", ") })}</p>
        </div>
      ) : null}

      {data.hiddenDone || data.overflow ? (
        <p className="board-hint board-result-hint">
          {data.hiddenDone ? t("board.hiddenDone", { count: data.hiddenDone, days: board.doneDays }) : ""}
          {data.overflow ? ` ${t("board.overflow", { count: data.overflow })}` : ""}
        </p>
      ) : null}

      <div className="board-scroll" ref={scrollArea}>
        <div className="board-head" role="row" style={{ ...grid, gridTemplateRows: `repeat(${layout.rows}, auto)` }}>
          {layout.cells.map((cell) => {
            const count = cellCount(cell.statuses);
            const wip = cell.wipLimit ? wipCount(cards, cell.statuses) : 0;
            const overLimit = cell.wipLimit !== null && wip > cell.wipLimit;
            const column = layout.columns[cell.col - 1];
            const blocked = Boolean(drag && cell.colSpan === 1 && column && !canDrop(column));
            const unmapped = cell.id === UNMAPPED_ZONE;
            return (
              <div
                className={`board-zone ${overLimit ? "board-zone--over" : ""} ${unmapped ? "board-zone--unmapped" : ""} ${cell.status ? "board-zone--status" : ""} ${blocked ? "board-zone--blocked" : ""}`}
                key={cell.id}
                role="columnheader"
                style={{
                  gridColumn: `${cell.col} / span ${cell.colSpan}`,
                  gridRow: `${cell.row} / span ${cell.rowSpan}`,
                }}
              >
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
                  <strong>{unmapped ? t("board.unmapped") : cell.name}</strong>
                  {unmapped ? <Warning aria-label={t("board.unmappedIcon")} size={16} /> : null}
                  <span className="board-zone__count">
                    {cell.wipLimit !== null ? `${wip} / ${cell.wipLimit}` : count}
                  </span>
                </div>
                <ProcessHints
                  targets={Object.values(schemes).flatMap((statuses) =>
                    statuses
                      .filter((status) => cell.statuses.includes(status.name))
                      .map((status) => ({ kind: "status" as const, targetId: status.id })),
                  )}
                />
                {cell.status && waiting.has(cell.status) ? (
                  <span className="board-zone__sub">{t("board.waiting")}</span>
                ) : null}
                {overLimit ? <span className="board-zone__sub">{t("board.wipOver")}</span> : null}
                {unmapped ? <span className="board-zone__sub">{cell.statuses.join(", ")}</span> : null}
                {!cell.status && !unmapped && cell.colSpan === 1 && cell.statuses.length > 1 ? (
                  <span className="board-zone__sub" title={cell.statuses.join(", ")}>
                    {cell.statuses.length > 2
                      ? `${cell.statuses[0]} … ${cell.statuses.at(-1)}`
                      : cell.statuses.join(", ")}
                  </span>
                ) : null}
                {blocked && drag ? (
                  <span className="board-zone__sub">
                    {t("board.noStatusesFor", { type: typeOf(drag.typeId)?.name ?? "" })}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>

        {shown.length === 0 ? (
          <div className="board-empty" data-testid="onboarding-board-empty">
            <p>{t(cards.length ? "board.allHidden" : "board.empty")}</p>
            <p>{canCreateOnBoard ? onboardingText.boardEmptyCreate : onboardingText.boardEmptyRead}</p>
            {!canCreateOnBoard ? (
              <Link className="link-action" to="/search">
                {onboardingText.openSearch}
              </Link>
            ) : null}
          </div>
        ) : null}

        {!compact && !composerLaneId && canCreateOnBoard ? (
          <div className="board-row" style={grid}>
            {layout.columns.map((column) => (
              <div className="board-cell" key={column.id}>
                {column.id !== UNMAPPED_ZONE ? createButton(column) : null}
              </div>
            ))}
          </div>
        ) : null}

        {lanes.map((lane) => {
          const collapsed = prefs.lanesCollapsed.includes(lane.id);
          const unique = new Set(lane.cards.map((entry) => entry.card.id)).size;
          return (
            <section aria-label={lane.title || boardName} className="board-lane" key={lane.id}>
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
                    {collapsed ? (
                      <CaretRight aria-hidden="true" size={14} />
                    ) : (
                      <CaretDown aria-hidden="true" size={14} />
                    )}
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
                  {layout.columns.map((column, index) => {
                    const entries = lane.cards.filter((entry) => columnIndex.get(entry.card.statusName) === index);
                    const allowed = canDrop(column);
                    return (
                      <div
                        aria-label={columnName(column) || t("board.unmapped")}
                        className={`board-cell ${drag ? (allowed ? "board-cell--can" : "board-cell--cannot") : ""} ${over?.column === column.id ? "board-cell--over" : ""}`}
                        key={column.id}
                        onDragLeave={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
                        }}
                        onDragOver={(event) => {
                          if (!drag) return;
                          // Бросок в «чужую» колонку принимаем, чтобы объяснить причину отказа (R-3.3).
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          if (over?.column !== column.id) setOver({ column: column.id, before: null });
                        }}
                        onDrop={(event) => onCellDrop(event, column)}
                        role="group"
                      >
                        {entries.map(({ card, repeat }) => (
                          <CardView
                            card={readOnly ? { ...card, canMove: false } : card}
                            selected={selected.has(card.key)}
                            onSelect={
                              selectable(card)
                                ? () =>
                                    setSelected((current) => {
                                      const next = new Set(current);
                                      if (next.has(card.key)) next.delete(card.key);
                                      else next.add(card.key);
                                      return next;
                                    })
                                : undefined
                            }
                            personal={personal}
                            density={prefs.density}
                            dragging={drag?.id === card.id}
                            dropBefore={over?.column === column.id && over.before === card.key && drag?.id !== card.id}
                            key={`${lane.id}:${card.id}`}
                            onDragEnd={() => {
                              setDrag(null);
                              setOver(null);
                            }}
                            onDragOverCard={() => {
                              if (drag && board.sort === "manual") setOver({ column: column.id, before: card.key });
                            }}
                            onDragStart={() => {
                              setNotice(null);
                              setDrag(card);
                            }}
                            onMove={(anchor) => openMoveMenu(card, anchor)}
                            outcomeLabel={(key) => outcomeLabel(card, key)}
                            repeat={repeat}
                            showStatus={column.statuses.length > 1}
                            typeName={typeOf(card.typeId)?.name ?? ""}
                            typeMark={typeOf(card.typeId)}
                            locale={locale}
                            overload={card.assignees.flatMap((person) => {
                              const load = overloaded.get(person.id);
                              return load ? [load] : [];
                            })}
                            reworkBugs={
                              prefs.bugsSeparate
                                ? []
                                : (card.rework?.bugs.filter(
                                    (bug) => bug.decision === "before_acceptance" && filteredIds.has(bug.id),
                                  ) ?? [])
                            }
                          />
                        ))}
                        {!compact && canCreateOnBoard && lane.id === composerLaneId && column.id !== UNMAPPED_ZONE
                          ? createButton(column)
                          : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {override ? (
        <WipExceptionDialog
          onClose={() => setOverride(null)}
          onConfirm={(reason) => runMove(override.card, override.choice, override.beforeKey, reason)}
        />
      ) : null}
      {chooser ? (
        <StatusChooser
          chooser={chooser}
          onChoose={(choice) => runMove(chooser.card, choice, chooser.beforeKey)}
          onClose={() => setChooser(null)}
          outcomeLabel={(key) => outcomeLabel(chooser.card, key)}
          waitingLabel={t("board.waiting")}
        />
      ) : null}
      {selectedCreateColumn && canCreateOnBoard ? (
        <CreateOnBoard
          boardId={board.id}
          columns={layout.columns}
          column={selectedCreateColumn}
          key={selectedCreateColumn.id}
          ownerSpaceId={ownerSpaceId}
          onClose={() => setCreateColumn(null)}
          onDone={setNotice}
        />
      ) : null}
    </section>
  );
}

function PersonalReworkRow({ bug }: { bug: ReworkBug }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const fix = useReworkAction(bug.ticket.key);
  return (
    <div className="board-personal-rework__row">
      <div>
        <Link to={`/tickets/${bug.ticket.key}`}>
          {bug.ticket.key} {bug.ticket.title}
        </Link>
        <small>
          <Link to={`/tickets/${bug.feature.key}`}>
            {bug.feature.key} {bug.feature.title}
          </Link>
          {" · "}
          {t(bug.fixState === "waiting_review" ? "board.rework.waitingReview" : "board.rework.waitingFix")}
          {bug.reworkRounds ? ` · ${t("board.rework.round", { count: bug.reworkRounds })}` : ""}
        </small>
        {fix.isError ? <p role="alert">{errorText(fix.error)}</p> : null}
      </div>
      {bug.canFix ? (
        <Button
          loading={fix.isPending}
          onClick={() => fix.mutate({ action: "fix", version: bug.ticket.version })}
          variant="secondary"
        >
          {t("board.rework.fixed")}
        </Button>
      ) : null}
    </div>
  );
}

function BoardWorkload({ wip }: { wip: BoardWip }) {
  const { t } = useI18n();
  const teams = wip.teams.filter(({ size, overloaded }) => size > 0 && overloaded * 100 > size * wip.teamShare);
  return (
    <div className="board-wip">
      {wip.banner.length ? (
        <section className="board-wip__banner" aria-label={t("board.wip.overload")}>
          <div className="board-wip__heading">
            <Warning size={18} aria-hidden="true" />
            <strong>{t(wip.selfOverloaded ? "board.wip.self" : "board.wip.overload")}</strong>
          </div>
          <ul>
            {wip.banner.slice(0, 5).map(({ person, load, norm }) => (
              <li key={person.id}>{t("board.wip.personOver", { name: person.name, load, norm })}</li>
            ))}
            {wip.banner.length > 5 ? <li>{t("board.wip.more", { count: wip.banner.length - 5 })}</li> : null}
          </ul>
          {teams.map((team) => (
            <p key={team.id}>{t("board.wip.teamOver", { name: team.name })}</p>
          ))}
        </section>
      ) : null}
      {wip.panel.length ? (
        <details className="board-wip__panel">
          <summary>{t("board.wip.panel")}</summary>
          <ul>
            {wip.panel.map(({ person, load, norm, level }) => {
              const subject = JSON.stringify(person.id);
              const query = `(assignee = ${subject} or tester = ${subject}) and statusCategory = active`;
              return (
                <li key={person.id}>
                  <Link to={`/search?q=${encodeURIComponent(query)}`}>{person.name}</Link>
                  <span>{t(`board.wip.level.${level}`, { load, norm })}</span>
                  <progress
                    max={Math.max(load, norm, 1)}
                    value={load}
                    aria-label={t("board.wip.progress", { name: person.name })}
                  />
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function CardView({
  card,
  personal,
  selected,
  onSelect,
  density,
  repeat,
  showStatus,
  typeName,
  typeMark,
  dragging,
  dropBefore,
  locale,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onMove,
  outcomeLabel,
  overload,
  reworkBugs,
}: {
  card: BoardCard;
  personal: BoardPersonal;
  selected: boolean;
  onSelect: (() => void) | undefined;
  density: CardDensity;
  repeat: boolean;
  showStatus: boolean;
  typeName: string;
  typeMark: Omit<Parameters<typeof TypeMark>[0], "size"> | undefined;
  dragging: boolean;
  dropBefore: boolean;
  locale: string;
  onDragStart(): void;
  onDragEnd(): void;
  onDragOverCard(): void;
  onMove(anchor: HTMLElement): void;
  outcomeLabel(key: string): string;
  overload: PersonLoad[];
  reworkBugs: BoardReworkBug[];
}) {
  const { t } = useI18n();
  const due = card.due
    ? new Date(`${card.due}T00:00:00`).toLocaleDateString(locale === "en" ? "en-GB" : "ru-RU", {
        day: "numeric",
        month: "short",
      })
    : null;
  const show = (field: NonNullable<BoardPersonal["cardFields"]>[number]) =>
    personal.cardFields === null || personal.cardFields.includes(field);
  const customFields = personal.cardFields !== null;
  const accentValue =
    personal.cardColor === "type"
      ? card.typeId
      : personal.cardColor === "status"
        ? card.statusName
        : personal.cardColor === "priority"
          ? card.priority
          : card.team?.id;
  const accent =
    personal.cardColor === "type"
      ? (typeMark?.color ?? cardAccent("type", accentValue))
      : cardAccent(personal.cardColor, accentValue);
  const people = card.assignees.map((person) => person.name).join(", ");
  return (
    <article
      aria-label={`${card.key} ${card.title}`}
      style={accent ? { borderInlineStart: `4px solid ${accent}` } : undefined}
      className={`board-card ${customFields ? "board-card--custom-fields" : ""} board-card--${density} ${repeat ? "board-card--repeat" : ""} ${dragging ? "is-dragging" : ""} ${dropBefore ? "board-card--drop-before" : ""} ${card.overdue ? "board-card--overdue" : ""}`}
      draggable={card.canMove}
      onDragEnd={onDragEnd}
      onDragOver={onDragOverCard}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.key);
        onDragStart();
      }}
    >
      <div className="board-card__top">
        {onSelect ? (
          <input
            aria-label={t("bulk.select", { key: card.key })}
            checked={selected}
            onChange={onSelect}
            type="checkbox"
          />
        ) : null}
        <Link className="board-card__key" to={`/tickets/${card.key}`}>
          {card.key}
        </Link>
        {show("numbers") && card.numbers.length ? (
          <span className="board-card__number">{card.numbers.join(" · ")}</span>
        ) : null}
        {card.canMove ? (
          <button
            aria-label={t("board.moveCard", { key: card.key })}
            className="board-card__move"
            onClick={(event) => onMove(event.currentTarget)}
            type="button"
          >
            <ArrowsOutCardinal aria-hidden="true" size={16} />
          </button>
        ) : (
          <LockSimple aria-label={t("board.cannotMove")} className="board-card__lock" size={14} />
        )}
      </div>
      <Link className="board-card__title" title={card.title} to={`/tickets/${card.key}`}>
        {card.title}
      </Link>
      {overload.map(({ person, load, norm }) => (
        <span className="board-wip__chip" key={person.id}>
          {t("board.wip.personOver", { name: person.name, load, norm })}
        </span>
      ))}
      {repeat ? <p className="board-card__repeat">{t("board.sameTicket")}</p> : null}
      {card.sharedWork ? (
        <div className="board-shared-summary">
          {card.coordinator ? <span>{t("board.shared.coordinator", { name: card.coordinator.name })}</span> : null}
          <div className="board-shared-summary__teams">
            {card.involvedTeams?.map((team) => (
              <span className="board-tag" key={team.id}>
                {team.name}
              </span>
            ))}
          </div>
          {card.sharedWork.total ? (
            <>
              <span>{t("board.shared.parts", { done: card.sharedWork.done, total: card.sharedWork.total })}</span>
              <progress
                max={card.sharedWork.total}
                value={card.sharedWork.done}
                aria-label={t("board.shared.parts", { done: card.sharedWork.done, total: card.sharedWork.total })}
              />
              <ul className="board-shared-summary__parts">
                {card.sharedWork.parts.map((part) => (
                  <li key={part.id}>
                    <Link to={`/tickets/${part.key}`} draggable={false} onClick={(event) => event.stopPropagation()}>
                      <strong>{part.team?.name ?? part.key}</strong>
                      {part.team ? <span>{part.key}</span> : null}
                    </Link>
                    <small>{part.statusName}</small>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      {card.rework ? (
        <div className="board-rework-summary">
          {card.rework.awaiting ? <span>{t("board.rework.awaiting", { count: card.rework.awaiting })}</span> : null}
          {card.rework.active ? <strong>{t("board.rework.active", { count: card.rework.active })}</strong> : null}
          {card.rework.known ? <span>{t("board.rework.known", { count: card.rework.known })}</span> : null}
        </div>
      ) : null}
      <div className="board-card__tags">
        {show("type") && (
          <span className="board-tag">
            {typeMark ? (
              <TypeMark color={typeMark.color} icon={typeMark.icon} iconColor={typeMark.iconColor ?? null} size={12} />
            ) : null}
            {typeName}
          </span>
        )}
        {show("streams") &&
          card.streams.map((stream) => (
            <span className="board-tag board-tag--stream" key={stream.id}>
              {stream.name}
            </span>
          ))}
        {show("team") && (customFields || density === "detailed") && card.team ? (
          <span className="board-tag">{card.team.name}</span>
        ) : null}
        {show("tags") && (customFields || density === "detailed")
          ? card.tags.map((tag) => (
              <span className="board-tag board-tag--muted" key={tag}>
                {tag}
              </span>
            ))
          : null}
        {show("parents") && customFields ? (
          card.parents.map((parent) => (
            <span className="board-tag board-tag--muted" key={parent.id}>
              {parent.key ? `${parent.key} · ${parent.title ?? ""}` : t("board.chips.none")}
            </span>
          ))
        ) : show("parents") && density !== "compact" && card.parents.length > 1 ? (
          <span className="board-tag board-tag--muted">{t("board.parents", { count: card.parents.length })}</span>
        ) : null}
      </div>
      <div className="board-card__meta">
        {!customFields && density === "compact" ? (
          <>
            {show("type") && (
              <span className="board-tag">
                {typeMark ? (
                  <TypeMark
                    color={typeMark.color}
                    icon={typeMark.icon}
                    iconColor={typeMark.iconColor ?? null}
                    size={12}
                  />
                ) : null}
                {typeName}
              </span>
            )}
            {show("streams") && card.streams.map((stream) => <span key={stream.id}>{stream.name}</span>)}
          </>
        ) : null}
        {show("status") && (
          <span className={customFields || showStatus || density !== "compact" ? "" : "vh"}>
            {card.statusName}
            {card.outcome ? ` · ${outcomeLabel(card.outcome)}` : ""}
          </span>
        )}
        {show("assignees") &&
          (people ? <span>{people}</span> : <span className="board-card__muted">{t("board.noAssignee")}</span>)}
        {show("due") && due ? (
          <span className="board-card__due">
            <CalendarBlank aria-hidden="true" size={14} />
            {due}
          </span>
        ) : null}
        {card.overdue ? (
          <Badge variant="danger">
            <Warning aria-hidden="true" size={14} />
            {t("board.overdue")}
          </Badge>
        ) : null}
        {card.aged ? (
          <Badge variant="warning">
            <Clock aria-hidden="true" size={14} />
            {t("board.aged")}
          </Badge>
        ) : null}
        {card.blocked ? <Badge variant="warning">{t("board.blockedFlag")}</Badge> : null}
        {show("priority") && (customFields || (density === "detailed" && card.priority !== "normal")) ? (
          <span>{t(`ticket.priority.${card.priority}` as MessageKey)}</span>
        ) : null}
      </div>
      {show("progress") && (customFields || density === "detailed") && card.progress && card.progress.total > 0 ? (
        <div
          aria-label={t("board.progress", { done: card.progress.done, total: card.progress.total })}
          className="board-card__progress"
          role="img"
        >
          <span style={{ width: `${Math.round((card.progress.done / card.progress.total) * 100)}%` }} />
        </div>
      ) : null}
      {reworkBugs.length ? (
        <ul className="board-rework-bugs" aria-label={t("board.rework.active", { count: reworkBugs.length })}>
          {reworkBugs.map((bug) => (
            <li key={bug.id}>
              <Link to={`/tickets/${bug.key}`} draggable={false} onClick={(event) => event.stopPropagation()}>
                <span>{bug.key}</span> {bug.title}
              </Link>
              <small>
                {bug.statusName}
                {bug.statusName === "Test"
                  ? ` · ${t(bug.fixState === "waiting_review" ? "board.rework.waitingReview" : "board.rework.waitingFix")}`
                  : ""}
                {bug.rounds ? ` · ${t("board.rework.round", { count: bug.rounds })}` : ""}
              </small>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

/** Выбор статуса на месте броска: не модальное окно, Esc и клик мимо закрывают, стрелки ходят по вариантам. */
function StatusChooser({
  chooser,
  onChoose,
  onClose,
  outcomeLabel,
  waitingLabel,
}: {
  chooser: Chooser;
  onChoose(choice: Choice): void;
  onClose(): void;
  outcomeLabel(key: string): string;
  waitingLabel: string;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const node = ref.current;
    // Закрыли выбор — фокус возвращается туда, откуда его открыли (кнопка «Переместить»).
    const previous = document.activeElement;
    node?.querySelector<HTMLButtonElement>("button[data-choice]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const all = [...(node?.querySelectorAll<HTMLButtonElement>("button[data-choice]") ?? [])];
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
        all[next]?.focus();
        event.preventDefault();
      }
    };
    const onOutside = (event: MouseEvent) => {
      if (node && !node.contains(event.target as Node)) close.current();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onOutside);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onOutside);
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) previous.focus();
    };
  }, []);
  const left = Math.max(8, Math.min(chooser.x, window.innerWidth - 300));
  const top = Math.max(8, Math.min(chooser.y, window.innerHeight - 320));
  let group = "";
  return (
    <div aria-label={chooser.title} className="board-chooser" ref={ref} role="dialog" style={{ left, top }}>
      <p className="board-chooser__title">{chooser.title}</p>
      {chooser.choices.length === 0 ? <p className="board-hint">{t("board.nowhere")}</p> : null}
      <ul>
        {chooser.choices.map((choice) => {
          const heading = choice.column.status ? choice.column.zoneId : choice.column.id;
          const showHeading = chooser.choices.some((item) => item.column.id !== choice.column.id) && heading !== group;
          group = heading;
          return (
            <li key={`${choice.column.id}:${choice.status.id}:${choice.outcome ?? ""}`}>
              {showHeading ? <span className="board-chooser__group">{choice.column.name}</span> : null}
              <button data-choice className="board-chooser__item" onClick={() => onChoose(choice)} type="button">
                <span>{choice.status.name}</span>
                {choice.outcome ? <span className="board-chooser__sub">{outcomeLabel(choice.outcome)}</span> : null}
                {choice.status.waiting ? <span className="board-chooser__sub">{waitingLabel}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <Button onClick={onClose} variant="ghost">
        {t("common.cancel")}
      </Button>
    </div>
  );
}

/** «Создать» на доске: тип и название; команда и стрим — из фильтра доски, карточка сразу на доске. */
function CreateOnBoard({
  boardId,
  column,
  columns,
  ownerSpaceId,
  onDone,
  onClose,
}: {
  boardId: string;
  column: BoardColumn;
  columns: BoardColumn[];
  ownerSpaceId: string | null;
  onDone(notice: NoticeState): void;
  onClose(): void;
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const types = useTicketTypes();
  const create = useCreateOnBoard(boardId);
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [useInitialStatus, setUseInitialStatus] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const spaces = useSpacesForCreate(!ownerSpaceId);
  const spaceBoard = Boolean(ownerSpaceId);
  const chosenType =
    typeId || types.data?.items.find((type) => type.key === "task")?.id || types.data?.items[0]?.id || "";
  useEffect(() => {
    if (!spaceBoard && !spaceId && spaces.length === 1) setSpaceId(spaces[0]!.id);
  }, [spaceBoard, spaceId, spaces.length, spaces[0]?.id]);
  const scheme = useScheme(chosenType, ownerSpaceId || spaceId || null);
  const statuses = (scheme.data?.statuses ?? []).filter((status) => column.statuses.includes(status.name));
  const [statusId, setStatusId] = useState("");
  const [outcome, setOutcome] = useState("");
  const absence = chosenType === "type-absence";
  const fallbackStatus = absence && !statuses.length ? scheme.data?.statuses[0] : undefined;
  const destination =
    (fallbackStatus && columns.find((c) => c.id !== UNMAPPED_ZONE && c.statuses.includes(fallbackStatus.name))?.name) ||
    t("board.unmapped");
  const initialPlacement = Boolean(fallbackStatus && useInitialStatus);
  const selectedStatus = statuses.find((status) => status.id === statusId) ?? statuses[0];
  const selectedOutcome = selectedStatus?.outcomes.includes(outcome) ? outcome : "";
  const suggestions = useParentSuggestions(
    {
      spaceId: ownerSpaceId || spaceId,
      typeId: chosenType,
      title: title.trim(),
      ...(templateId ? { templateId } : {}),
    },
    !create.isPending,
  );
  const availableOutcomes = (selectedStatus?.outcomes ?? []).filter((key) => key !== CANCELLED_OUTCOME);
  const ready = Boolean(
    !scheme.isFetching &&
      (absence || (title.trim() && description.length <= DESCRIPTION_LIMIT)) &&
      (!absence || (startDate && endDate && startDate <= endDate)) &&
      chosenType &&
      (selectedStatus || initialPlacement) &&
      (spaceBoard || spaceId) &&
      (selectedStatus?.category !== "done" || selectedOutcome),
  );
  const draft: BoardCreateTicketInput = {
    typeId: chosenType,
    title:
      title.trim() || (absence ? (types.data?.items.find((type) => type.id === chosenType)?.name ?? "Absence") : ""),
    ...(!absence && description.trim() ? { description } : {}),
    ...(absence ? { startDate, endDate } : {}),
    ...(suggestions.parentKey ? { parentKey: suggestions.parentKey } : {}),
    ...(!initialPlacement ? { zoneId: column.zoneId, statusId: selectedStatus?.id ?? "" } : {}),
    ...(selectedOutcome ? { outcome: selectedOutcome } : {}),
    ...(templateId ? { templateId } : {}),
    ...(spaceBoard ? {} : { spaceId }),
  };
  const submission = useRecordSubmission({
    draft,
    validate: () => (ready ? null : t("error.validation_failed")),
    create: (input) => create.mutateAsync(input),
    errorMessage: errorText,
    onSuccess: ({ ticket, onBoard }) => {
      setTitle("");
      onClose();
      onDone(
        onBoard
          ? { tone: "success", text: t("board.created", { key: ticket.key }), link: `/tickets/${ticket.key}` }
          : {
              tone: "info",
              text: t("board.createdOff", { key: ticket.key }),
              link: `/tickets/${ticket.key}`,
            },
      );
    },
  });
  function close() {
    if (!submission.pending) onClose();
  }

  return (
    <Dialog
      className="board-create-dialog"
      closeLabel={t("board.close")}
      open
      onClose={close}
      title={t("board.createIn", { zone: column.name })}
    >
      <CreateRecordForm
        label={t("board.createSubmit")}
        className="board-create"
        onSubmit={(event) => void submission.submit(event)}
        pending={submission.pending}
        error={submission.error}
        titleField={{
          label: t("board.createTitle"),
          value: title,
          onChange: setTitle,
          required: !absence,
          maxLength: 500,
          autoFocus: true,
        }}
        actions={
          <div className="dialog-actions">
            <Button disabled={submission.pending} onClick={close} type="button" variant="secondary">
              {t("common.cancel")}
            </Button>
            <Button disabled={!ready || submission.status === "success"} loading={submission.pending} type="submit">
              {t("board.createSubmit")}
            </Button>
          </div>
        }
      >
        {submission.completionError && submission.result ? (
          <p role="alert">
            {t("board.created", { key: submission.result.ticket.key })} {errorText(submission.completionError)}
          </p>
        ) : null}

        <div className="board-create__actions">
          <TicketTypeSelect
            label={t("board.createType")}
            types={types.data?.items ?? []}
            value={chosenType}
            onChange={(id) => {
              setTypeId(id);
              setUseInitialStatus(false);
              setTemplateId("");
              setStatusId("");
              setOutcome("");
            }}
          />
          {spaceBoard ? null : (
            <OptionPicker
              label={t("board.createSpace")}
              value={spaceId}
              onChange={(value) => {
                setSpaceId(value);
                setUseInitialStatus(false);
                setStatusId("");
                setOutcome("");
              }}
              options={[{ value: "", label: "—" }, ...spaces.map((space) => ({ value: space.id, label: space.name }))]}
            />
          )}
          {statuses.length > 1 ? (
            <OptionPicker
              label={t("ticket.status")}
              value={selectedStatus?.id ?? ""}
              onChange={(value) => {
                setStatusId(value);
                setOutcome("");
              }}
              options={statuses.map((status) => ({ value: status.id, label: status.name }))}
            />
          ) : null}
          {selectedStatus?.category === "done" ? (
            <OptionPicker
              label={t("ticket.outcome")}
              value={selectedOutcome}
              onChange={setOutcome}
              options={[
                { value: "", label: "—" },
                ...availableOutcomes.map((key) => ({
                  value: key,
                  label:
                    types.data?.items.find((type) => type.id === chosenType)?.outcomes.find((item) => item.key === key)
                      ?.label ?? key,
                })),
              ]}
            />
          ) : null}
        </div>
        {absence ? (
          <div className="board-create__actions board-create__dates">
            <Input
              label={t("absence.start")}
              type="date"
              required
              value={startDate}
              max={endDate || undefined}
              onChange={(event) => setStartDate(event.target.value)}
            />
            <Input
              label={t("absence.end")}
              type="date"
              required
              value={endDate}
              min={startDate || undefined}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </div>
        ) : null}
        {scheme.isPending ? <Loading /> : null}
        {scheme.isError ? <ErrorState error={scheme.error} onRetry={() => void scheme.refetch()} /> : null}
        {scheme.data && !statuses.length && !fallbackStatus ? (
          <p className="ui-field__hint">{t("board.createNoStatus")}</p>
        ) : null}
        {fallbackStatus ? (
          <label className="board-create__placement">
            <input
              type="checkbox"
              checked={useInitialStatus}
              onChange={(event) => setUseInitialStatus(event.target.checked)}
            />{" "}
            <span>
              {locale === "ru"
                ? `Создать в начальном статусе «${fallbackStatus.name}» в колонке «${destination}» вместо «${column.name}».`
                : `Create in the initial status “${fallbackStatus.name}” in “${destination}” instead of “${column.name}”.`}
            </span>
          </label>
        ) : null}
        {!absence ? (
          <CreateTicketDescription value={description} onChange={setDescription} disabled={submission.pending} />
        ) : null}
        <ParentSuggestions suggestions={suggestions} />
        <Disclosure className="board-create__details" label={locale === "ru" ? "Подробности" : "Details"}>
          <OptionPicker
            label={t("tickets.template")}
            value={templateId}
            onChange={setTemplateId}
            options={[
              { value: "", label: t("tickets.noTemplate") },
              ...(types.data?.items.find((type) => type.id === chosenType)?.templates ?? []).map((template) => ({
                value: template.id,
                label: template.name,
              })),
            ]}
          />
        </Disclosure>
        <MechanicHint compact id="create" />
      </CreateRecordForm>
    </Dialog>
  );
}

function useSpacesForCreate(enabled: boolean) {
  const spaces = useSpaces();
  return enabled ? (spaces.data?.items ?? []).filter((space) => space.rights.includes("create")) : [];
}
