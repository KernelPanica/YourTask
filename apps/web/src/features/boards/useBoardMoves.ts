import { useTransitionReadiness } from "../tickets/useTransitionReadiness";
import { transitionRequirementText, isWorkflowDenial } from "../tickets/transitionRequirements";
import {
  dropOptions,
  UNMAPPED_ZONE,
  type BoardCard,
  type BoardColumn,
  type TicketType,
  type TicketTransition,
} from "@yourtask/contracts";
import { useRef, useState, type DragEvent } from "react";
import { useMoveCard, useReorder, type LoadedBoard } from "../../api/boards";
import { ApiError } from "../../api/client";
import { useFields } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import type { Choice, Chooser, NoticeState } from "./board-screen-types";
import { orderSnapshot, placementAt, reorderCards, type DropMark } from "./cardOrder";

/** Drag/drop and keyboard moves share status choices, ordering, conflicts and WIP overrides. */
export function useBoardMoves({
  board,
  schemes,
  shown,
  columns,
  columnIndex,
  typeOf,
  setNotice,
}: {
  board: LoadedBoard["board"];
  schemes: LoadedBoard["schemes"];
  shown: BoardCard[];
  columns: BoardColumn[];
  columnIndex: Map<string, number>;
  typeOf: (id: string) => TicketType | undefined;
  setNotice: (notice: NoticeState) => void;
}) {
  const { t } = useI18n();
  const fields = useFields();
  const errorText = useErrorText();
  const move = useMoveCard(board.id);
  const sending = useRef(false);
  const reorder = useReorder(board.id);
  const [drag, setDrag] = useState<BoardCard | null>(null);
  const [over, setOver] = useState<DropMark | null>(null);
  const [chooser, setChooser] = useState<Chooser | null>(null);
  const [contextual, setContextual] = useState<{
    card: BoardCard;
    choice: Choice;
    beforeKey: string | null;
    blockers?: string[] | undefined;
  } | null>(null);
  const [override, setOverride] = useState<{
    card: BoardCard;
    choice: Choice;
    beforeKey: string | null;
    changes?: TicketTransition["changes"];
  } | null>(null);
  const active = drag ?? chooser?.card ?? null;
  const current = active && shown.find((card) => card.key === active.key);
  const revisionMatches = !current || (current.version === active?.version && current.statusId === active?.statusId);
  const readiness = useTransitionReadiness(revisionMatches ? active : null);
  const blockersFor = (card: BoardCard, choice: Choice): string[] | undefined => {
    if (card.unavailableStatusIds?.includes(choice.status.id)) return ["statusId"];
    if (choice.status.id === card.statusId) return [];
    if (!revisionMatches || !readiness.data || active?.key !== card.key || active.version !== card.version) return;
    return (
      readiness.data.choices.find((item) => item.statusId === choice.status.id && item.outcome === choice.outcome)
        ?.blockers ?? ["unavailable"]
    );
  };
  const blockerText = (field: string) =>
    transitionRequirementText(
      field,
      "",
      t,
      (key) => fields.data?.items.find((field) => field.key === key)?.name ?? key,
    );
  const choiceFeedback = (card: BoardCard, choice: Choice) => {
    const blockers = blockersFor(card, choice);
    if (!blockers) return t(readiness.phase === "loading" ? "ticket.readiness.checking" : "ticket.readiness.unknown");
    return blockers.length ? [...new Set(blockers.map(blockerText))].join(" ") : t("ticket.readiness.ready");
  };
  /** Все статусы в зоне, что подходят типу; завершённые — с исходом (кроме отмены: она с причиной). */
  const choicesFor = (card: BoardCard, column: BoardColumn): Choice[] =>
    dropOptions(column, schemes[card.scheme] ?? []).flatMap((status) =>
      status.category === "done"
        ? status.outcomes.filter((outcome) => outcome !== "cancelled").map((outcome) => ({ column, status, outcome }))
        : [{ column, status }],
    );

  const columnCards = (column: BoardColumn) => {
    const index = columns.indexOf(column);
    return shown.filter((card) => columnIndex.get(card.statusName) === index);
  };

  const orderFor = (card: BoardCard, column: BoardColumn, beforeKey: string | null) =>
    reorderCards(
      columnCards(column).map((item) => item.key),
      card.key,
      beforeKey,
      "before",
    );

  const saveOrder = (card: BoardCard, cards: BoardCard[], order: string[]) => {
    if (reorder.isPending || move.isPending) return;
    setNotice(null);
    setChooser(null);
    reorder.mutate(
      { order, expected: orderSnapshot(cards) },
      {
        onError: (error) =>
          setNotice({
            tone: "danger",
            text:
              error instanceof ApiError && error.status === 409
                ? t("board.conflict", { key: card.key })
                : errorText(error),
          }),
      },
    );
  };

  const runMove = (
    card: BoardCard,
    choice: Choice,
    beforeKey: string | null,
    reason?: string,
    changes?: TicketTransition["changes"],
  ) => {
    if (sending.current || move.isPending) return;
    const blockers = blockersFor(card, choice);
    if (card.unavailableStatusIds?.includes(choice.status.id)) return;
    if (changes === undefined && !reason && blockers?.length) {
      setChooser(null);
      setContextual({ card, choice, beforeKey, blockers });
      return;
    }
    setChooser(null);
    setOverride(null);
    setNotice(null);
    const order = board.sort === "manual" ? orderFor(card, choice.column, beforeKey) : undefined;
    if (choice.status.id === card.statusId && !order) return;
    sending.current = true;
    move.mutate(
      {
        key: card.key,
        version: card.version,
        ...(changes ? { changes } : {}),
        zoneId: choice.column.zoneId,
        statusId: choice.status.id,
        ...(choice.outcome ? { outcome: choice.outcome } : {}),
        ...(order ? { order } : {}),
        ...(reason ? { wipOverride: { reason } } : {}),
      },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: () => setContextual(null),
        onError: (error) => {
          if (error instanceof ApiError && error.code === "wip_blocked") {
            const details = error.problem?.wip;
            if (details?.canOverride) {
              setOverride({ card, choice, beforeKey, changes });
            } else {
              setNotice({ tone: "danger", text: t("board.wip.blocked") });
            }
          } else if (error instanceof ApiError && isWorkflowDenial(error)) {
            setContextual({ card, choice, beforeKey, blockers: error.problem?.errors?.map((item) => item.field) });
            setNotice({
              tone: "danger",
              text: t("board.blocked", { key: card.key, status: choice.status.name }),
              // Что заполнить — тем же языком, что в карточке тикета.
              items: (error.problem?.errors ?? []).map((item) =>
                transitionRequirementText(
                  item.field,
                  item.message,
                  t,
                  (key) => fields.data?.items.find((field) => field.key === key)?.name ?? key,
                ),
              ),
              link: `/tickets/${card.key}`,
            });
          } else if (error instanceof ApiError && error.code === "version_conflict") {
            setContextual(null);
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
    const available = choices.filter((choice) => !card.unavailableStatusIds?.includes(choice.status.id));
    const typeName = typeOf(card.typeId)?.name ?? "";
    if (!available.length) {
      const excluded = dropOptions(column, schemes[card.scheme] ?? []).some((s) =>
        card.unavailableStatusIds?.includes(s.id),
      );
      setNotice({
        tone: "danger",
        text: excluded
          ? t("board.unavailable", { key: card.key, status: card.statusName })
          : t("board.notForType", { type: typeName, zone: columnName(column), statuses: column.statuses.join(", ") }),
      });
      return;
    }
    if (choices.length === 1) {
      runMove(card, choices[0] as Choice, beforeKey);
      return;
    }
    setChooser({ card, title: t("board.chooseIn", { zone: columnName(column) }), choices, beforeKey, x, y });
  };

  /** «Переместить» с клавиатуры: все колонки, куда этому типу можно. */
  const openMoveMenu = (card: BoardCard, anchor: HTMLElement, laneCards?: BoardCard[]) => {
    const rect = anchor.getBoundingClientRect();
    const choices = columns
      .filter((column) => column.id !== UNMAPPED_ZONE)
      .flatMap((column) => choicesFor(card, column))
      .filter(
        (choice, index, all) =>
          choice.status.id !== card.statusId &&
          all.findIndex((item) => item.status.id === choice.status.id && item.outcome === choice.outcome) === index,
      );
    const column = columns[columnIndex.get(card.statusName) ?? -1];
    const neighbours = laneCards?.filter(
      (item) => columnIndex.get(item.statusName) === columnIndex.get(card.statusName),
    );
    const at = neighbours?.findIndex((item) => item.id === card.id) ?? -1;
    setChooser({
      card,
      title: t("board.moveTo", { key: card.key }),
      choices,
      ...(board.sort === "manual" && column && neighbours && at >= 0 && neighbours.length > 1
        ? { adjacent: { column, previous: neighbours[at - 1]?.key ?? null, next: neighbours[at + 1]?.key ?? null } }
        : {}),
      beforeKey: null,
      x: rect.left,
      y: rect.bottom + 4,
    });
  };

  const moveAdjacent = (direction: -1 | 1) => {
    if (!chooser?.adjacent) return;
    const { column, previous, next } = chooser.adjacent;
    const key = direction < 0 ? previous : next;
    if (!key) return;
    const cards = columnCards(column);
    const order = reorderCards(
      cards.map((item) => item.key),
      chooser.card.key,
      key,
      "swap",
    );
    if (order) saveOrder(chooser.card, cards, order);
  };

  const inColumn = (card: BoardCard, column: BoardColumn) =>
    columnIndex.get(card.statusName) === columns.indexOf(column);
  const canDrop = (column: BoardColumn, laneCards?: BoardCard[]) =>
    !drag ||
    (inColumn(drag, column)
      ? board.sort === "manual" && (!laneCards || laneCards.some((item) => item.id === drag.id))
      : column.id !== UNMAPPED_ZONE &&
        choicesFor(drag, column).some((choice) => !drag.unavailableStatusIds?.includes(choice.status.id)));

  const columnFeedback = (column: BoardColumn, laneCards: BoardCard[]) => {
    if (!drag || inColumn(drag, column)) return null;
    const choices = choicesFor(drag, column);
    if (!canDrop(column, laneCards))
      return {
        kind: "unavailable",
        text: choices.length
          ? [...new Set(choices.map((choice) => choiceFeedback(drag, choice)))].join(" ")
          : t("board.notForType", {
              type: typeOf(drag.typeId)?.name ?? "",
              zone: columnName(column),
              statuses: column.statuses.join(", "),
            }),
      };
    const requirements = choices.some((choice) => blockersFor(drag, choice)?.length);
    const text = [
      ...new Set(
        choices.map(
          (choice) => `${choices.length > 1 ? choice.status.name + ": " : ""}${choiceFeedback(drag, choice)}`,
        ),
      ),
    ].join("\n");
    return { kind: requirements ? "required" : readiness.data ? "ready" : "checking", text };
  };

  /** Re-evaluate the exact hit at drop time, even if React has not painted the final dragover. */
  const targetFor = (event: DragEvent, column: BoardColumn, lane: string, cards: BoardCard[]): DropMark => {
    const empty: DropMark = { column: column.id, lane, key: null, placement: "after" };
    if (!drag || board.sort !== "manual" || !canDrop(column, cards)) return empty;
    const hit = (event.target as Element).closest<HTMLElement>("[data-board-key]");
    if (!hit) {
      const next = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-board-key]")).find(
        (el) => el.getBoundingClientRect().top > event.clientY,
      );
      return next ? { ...empty, key: next.dataset.boardKey ?? null, placement: "before" } : empty;
    }
    const rect = hit.getBoundingClientRect();
    const target = cards.find((item) => item.key === hit.dataset.boardKey);
    if (!target) return empty;
    const swap = target.canMove && target.statusName === drag.statusName && cards.some((item) => item.id === drag.id);
    return {
      ...empty,
      key: target.key,
      placement: placementAt(rect.height ? (event.clientY - rect.top) / rect.height : 0.5, swap),
    };
  };

  const onCellOver = (event: DragEvent, column: BoardColumn, lane: string, cards: BoardCard[]) => {
    if (!drag) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const next = targetFor(event, column, lane, cards);
    if (
      next.column !== over?.column ||
      next.lane !== over.lane ||
      next.key !== over.key ||
      next.placement !== over.placement
    )
      setOver(next);
  };

  const onCellDrop = (event: DragEvent, column: BoardColumn, lane: string, cards: BoardCard[]) => {
    event.preventDefault();
    const card = drag;
    const target = targetFor(event, column, lane, cards);
    setDrag(null);
    setOver(null);
    if (!card || !card.canMove || target.key === card.key || move.isPending || reorder.isPending) return;
    const members = columnCards(column);
    if (inColumn(card, column)) {
      if (board.sort !== "manual") {
        setNotice({ tone: "info", text: t(board.canEdit ? "board.autoOrder" : "board.autoHint") });
        return;
      }
      if (!cards.some((item) => item.id === card.id)) {
        setNotice({ tone: "info", text: t("board.sameLane") });
        return;
      }
      const order = reorderCards(
        members.map((item) => item.key),
        card.key,
        target.key,
        target.placement,
      );
      if (order) saveOrder(card, members, order);
      return;
    }
    const before =
      target.key && target.placement === "after"
        ? (members[members.findIndex((item) => item.key === target.key) + 1]?.key ?? null)
        : target.key;
    dropInto(card, column, before, event.clientX, event.clientY);
  };

  return {
    contextual,
    setContextual,
    movePending: move.isPending,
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
    moveAdjacent,
    onCellOver,
    onCellDrop,
    canDrop,
    columnFeedback,
    choiceFeedback,
  };
}
