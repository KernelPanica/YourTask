import { automaticZoneColor } from "./BoardNavigation";
import { BoardCardSettings } from "./BoardCardSettings";
import type { BoardPersonal } from "./board-personal";
import { FilterTemplates } from "../search/FilterTemplates";
import { useQueries } from "@tanstack/react-query";
import type { StatusScheme } from "@yourtask/contracts";
import { api } from "../../api/client";
import { Plus, Trash as TrashIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  BOARD_CHIPS,
  BOARD_LANES,
  BOARD_SORTS,
  type BoardChip,
  type BoardFilter,
  type BoardLanes,
  type BoardSort,
  type BoardZoneInput,
} from "@yourtask/contracts";
import { useDeleteBoard, useSetZones, useUpdateBoard, type LoadedBoard } from "../../api/boards";
import { directoryKeys, useFields, useTicketTypes } from "../../api/hooks";
import { Banner, Button, Card, Disclosure, Dialog, Select, Tabs, TextField as Input } from "@yourworkspace/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { useErrorText } from "../directory/shared";
import { BoardTemplatePanel } from "./BoardTemplatePanel";
import { BoardQueryPresets } from "./BoardQueryPresets";
import "./board-settings-feedback.css";
import "./board-zone-order.css";
import { orderedZones, moveZone, shiftZone, zoneDepth } from "./zoneOrder";
import { WipBoardSettings } from "./WipBoardSettings";

/**
 * Настройка доски — у владельца (личная) или с правом «Настраивать доски пространства»:
 * фильтр, раскладка, сортировка, срок для завершённых, чипы и дерево зон (R-2.18, R-2.19).
 */
export function BoardSettings({
  data,
  onClose,
  registerCloseGuard,
  personal,
  onPersonalChange,
}: {
  data: LoadedBoard;
  personal?: BoardPersonal;
  onPersonalChange?(patch: Partial<BoardPersonal>): void;
  onClose(): void;
  registerCloseGuard?(handler: (() => void) | null): void;
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const { board } = data;
  const update = useUpdateBoard(board.id);
  const zonesSave = useSetZones(board.id);
  const remove = useDeleteBoard(board.id);
  const [name, setName] = useState(board.name);
  const [query, setQuery] = useState(board.query);
  const [lanes, setLanes] = useState<BoardLanes>(board.lanes);
  const [sort, setSort] = useState<BoardSort>(board.sort);
  const [doneDays, setDoneDays] = useState(String(board.doneDays));
  const [chips, setChips] = useState<BoardChip[]>(board.chips);
  const [tqlLanes, setTqlLanes] = useState<BoardFilter[]>(board.tqlLanes);
  const [tqlChips, setTqlChips] = useState<BoardFilter[]>(board.tqlChips);
  const fields = useFields();
  // Свои измерения (R-2.14): дорожки и чипы по любому из них.
  const dimensionFields = (fields.data?.items ?? []).filter(
    (field) => field.kind === "dimension" && !["team", "stream", "involvedTeams", "coordinator"].includes(field.key),
  );
  const [zones, setZones] = useState<BoardZoneInput[]>(() => board.zones.map((zone) => ({ ...zone })));
  const [draggedZone, setDraggedZone] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; placement: "before" | "after" | "inside" } | null>(null);
  const [moveAnnouncement, setMoveAnnouncement] = useState("");
  const [section, setSection] = useState("general");
  const [expandedZone, setExpandedZone] = useState<string | null>(null);
  const [statusSearch, setStatusSearch] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [closeError, setCloseError] = useState<unknown>(null);
  const types = useTicketTypes();
  const ownerSpaceId = board.owner.kind === "space" ? board.owner.spaceId : null;
  const workflowCards = [...new Map(data.cards.map((card) => [`${card.typeId}:${card.spaceId}`, card])).values()];
  const workflows = workflowCards.length
    ? workflowCards.map((card) => ({ typeId: card.typeId, spaceId: card.spaceId }))
    : (types.data?.items ?? []).map((type) => ({ typeId: type.id, spaceId: ownerSpaceId }));
  const schemeQueries = useQueries({
    queries: workflows
      .filter(({ typeId, spaceId }) => !data.schemes?.[typeId + ":" + spaceId])
      .map(({ typeId, spaceId }) => ({
        enabled: section === "zones",
        queryKey: [...directoryKeys.schemes, typeId, spaceId ?? "default"],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          api<StatusScheme>(
            `/api/v1/ticket-types/${encodeURIComponent(typeId)}/scheme${spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : ""}`,
            { signal },
          ),
      })),
  });
  const statusNames = [
    ...new Set([
      ...Object.values(data.schemes ?? {}).flatMap((items) => items.map((item) => item.name)),
      ...schemeQueries.flatMap((query) => query.data?.statuses.map((status) => status.name) ?? []),
    ]),
  ];
  const unmapped = statusNames.filter((status) => !zones.some((zone) => zone.statuses.includes(status)));
  const [saved, setSaved] = useState<"general" | "zones" | null>(null);
  const generalDirty = useRef(false);
  const zonesDirty = useRef(false);
  const busy = update.isPending || zonesSave.isPending || remove.isPending;
  const applyGeneral = (next: typeof board) => {
    setName(next.name);
    setQuery(next.query);
    setLanes(next.lanes);
    setSort(next.sort);
    setDoneDays(String(next.doneDays));
    setChips(next.chips);
    setTqlLanes(next.tqlLanes);
    setTqlChips(next.tqlChips);
  };
  const applyZones = (next: typeof board) => {
    setZones(next.zones.map((zone) => ({ ...zone })));
  };
  useEffect(() => {
    // Refresh clean sections only; another action may refetch while a draft is open.
    if (!generalDirty.current && !update.isPending) applyGeneral(board);
    if (!zonesDirty.current && !zonesSave.isPending) applyZones(board);
  }, [board]);
  const editGeneral = () => {
    generalDirty.current = true;
    setSaved(null);
  };
  const editZones = () => {
    zonesDirty.current = true;
    setSaved(null);
  };
  const deleteBoard = () => {
    if (busy) return;
    setSaved(null);
    remove.reset();
    remove.mutate(undefined, { onSuccess: () => navigate("/boards") });
  };
  const requestClose = () => {
    if (busy) return;
    if (generalDirty.current || zonesDirty.current) setConfirmClose(true);
    else onClose();
  };
  useEffect(() => {
    registerCloseGuard?.(requestClose);
    return () => registerCloseGuard?.(null);
  });
  const zonePayload = () => zones.map((zone) => ({ ...zone, wipLimit: zone.wipLimit || null }));
  const saveAndClose = async () => {
    setCloseError(null);
    try {
      if (generalDirty.current) {
        if (!name.trim()) {
          setCloseError(new Error(locale === "ru" ? "Укажите название доски" : "Enter a board name"));
          return;
        }
        const next = await update.mutateAsync({
          name,
          query,
          lanes,
          sort,
          doneDays: Number(doneDays) || 0,
          chips,
          tqlLanes,
          tqlChips,
        });
        applyGeneral(next);
        generalDirty.current = false;
      }
      if (zonesDirty.current) {
        const next = await zonesSave.mutateAsync(zonePayload());
        applyZones(next);
        zonesDirty.current = false;
      }
      onClose();
    } catch (error) {
      setCloseError(error);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSaved(null);
    remove.reset();
    update.mutate(
      { name, query, lanes, sort, doneDays: Number(doneDays) || 0, chips, tqlLanes, tqlChips },
      {
        onSuccess: (next) => {
          applyGeneral(next);
          generalDirty.current = false;
          setSaved("general");
        },
      },
    );
  };
  const saveZones = () => {
    if (busy) return;
    setSaved(null);
    zonesSave.mutate(zonePayload(), {
      onSuccess: (next) => {
        applyZones(next);
        zonesDirty.current = false;
        setSaved("zones");
      },
    });
  };
  const patchZone = (index: number, patch: Partial<(typeof zones)[number]>) => {
    editZones();
    setZones(zones.map((zone, at) => (at === index ? { ...zone, ...patch } : zone)));
  };

  const canTarget = (id: string, targetId: string) => {
    const visited = new Set<string>();
    let current: string | null | undefined = targetId;
    while (current) {
      if (current === id || visited.has(current)) return false;
      visited.add(current);
      current = zones.find((zone) => zone.id === current)?.parentId;
    }
    return true;
  };
  const applyMove = (next: BoardZoneInput[], id: string) => {
    if (busy || next === zones) return;
    editZones();
    setZones(next);
    const zone = next.find((item) => item.id === id);
    setMoveAnnouncement(locale === "ru" ? `Перемещено: ${zone?.name}` : `Moved: ${zone?.name}`);
  };
  const targetLabel = (placement: "before" | "after" | "inside", name: string) =>
    locale === "ru"
      ? `${placement === "before" ? "Перед" : placement === "after" ? "После" : "Внутрь группы"}: ${name}`
      : `${placement === "before" ? "Before" : placement === "after" ? "After" : "Inside group"}: ${name}`;

  return (
    <Card aria-label={t("board.settings")} className="board-settings">
      <Dialog
        open={confirmClose}
        onClose={() => setConfirmClose(false)}
        closeDisabled={busy}
        title={locale === "ru" ? "Сохранить изменения?" : "Save changes?"}
        actions={
          <>
            <Button disabled={busy} onClick={() => void saveAndClose()}>
              {locale === "ru" ? "Сохранить и закрыть" : "Save and close"}
            </Button>
            <Button disabled={busy} variant="danger" onClick={onClose}>
              {locale === "ru" ? "Отказаться от изменений" : "Discard changes"}
            </Button>
            <Button disabled={busy} variant="ghost" onClick={() => setConfirmClose(false)}>
              {locale === "ru" ? "Вернуться к редактированию" : "Keep editing"}
            </Button>
          </>
        }
      >
        <p>
          {locale === "ru"
            ? "Есть несохранённые изменения настроек или зон."
            : "Settings or zones have unsaved changes."}
        </p>
        {closeError ? (
          <Banner
            tone="error"
            title={
              closeError instanceof Error && !("problem" in closeError) ? closeError.message : errorText(closeError)
            }
          />
        ) : null}
      </Dialog>
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        closeDisabled={busy}
        title={locale === "ru" ? `Удалить доску «${board.name}»?` : `Delete board “${board.name}”?`}
        actions={
          <>
            {!remove.isError && (
              <Button disabled={busy} variant="danger" onClick={deleteBoard}>
                {locale === "ru" ? "Подтвердить удаление" : "Confirm deletion"}
              </Button>
            )}
            <Button disabled={busy} variant="ghost" onClick={() => setConfirmDelete(false)}>
              {locale === "ru" ? "Отмена" : "Cancel"}
            </Button>
          </>
        }
      >
        <p>
          {locale === "ru"
            ? "Доска, её зоны и настройки будут удалены. Карточки останутся. Отменить удаление нельзя."
            : "The board, its zones and settings will be deleted. Tickets remain. Deletion cannot be undone."}
        </p>
        {remove.isError ? (
          <Banner
            tone="error"
            title={errorText(remove.error)}
            actions={
              <Button disabled={busy} variant="danger" onClick={deleteBoard}>
                {locale === "ru" ? "Повторить удаление" : "Retry deletion"}
              </Button>
            }
          />
        ) : null}
      </Dialog>
      <Tabs
        label={t("board.settings")}
        value={section}
        onChange={setSection}
        items={[
          ...(personal && onPersonalChange
            ? [
                {
                  id: "cards",
                  label: locale === "ru" ? "Карточки" : "Cards",
                  content: <BoardCardSettings value={personal} onChange={onPersonalChange} />,
                },
              ]
            : []),
          {
            id: "general",
            label: locale === "en" ? "General" : "Основное",
            content: (
              <form
                id={`board-settings-${board.id}`}
                className="board-settings__feedback"
                onSubmit={submit}
                onChangeCapture={editGeneral}
              >
                <fieldset className="board-settings__fields board-settings__form" disabled={busy} aria-busy={busy}>
                  <Input
                    label={t("board.name")}
                    onChange={(event) => setName(event.target.value)}
                    required
                    value={name}
                  />
                  <p className="board-settings__owner">
                    {board.owner.kind === "space" ? board.owner.spaceName : t("boards.personal")}
                  </p>
                  <Disclosure className="board-options" label={locale === "ru" ? "Фильтр карточек" : "Card filter"}>
                    <Input
                      {...(update.isError ? { error: errorText(update.error) } : {})}
                      hint={t(query.trim() ? "board.queryHint" : "boards.allVisible")}
                      label={t("board.query")}
                      onChange={(event) => setQuery(event.target.value)}
                      value={query}
                    />
                    <BoardQueryPresets
                      currentQuery={query}
                      ownerSpaceId={board.owner.kind === "space" ? board.owner.spaceId : undefined}
                      onApply={(presetQuery) => {
                        editGeneral();
                        setQuery(presetQuery);
                      }}
                    />
                  </Disclosure>
                  <Disclosure
                    className="board-options"
                    label={locale === "ru" ? "Отображение и сортировка" : "Display and sorting"}
                  >
                    <Select
                      {...(lanes === "involvedTeams" ? { hint: t("board.lanes.involvedTeamsHint") } : {})}
                      label={t("board.lanes")}
                      onChange={(event) => setLanes(event.target.value as BoardLanes)}
                      value={lanes}
                    >
                      {BOARD_LANES.map((mode) => (
                        <option key={mode} value={mode}>
                          {t(`board.lanes.${mode}` as MessageKey)}
                        </option>
                      ))}
                      {dimensionFields.map((field) => (
                        <option key={field.key} value={`field:${field.key}`}>
                          {t("board.lanes.byField", { name: field.name })}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label={t("board.sort")}
                      onChange={(event) => setSort(event.target.value as BoardSort)}
                      value={sort}
                    >
                      {BOARD_SORTS.map((mode) => (
                        <option key={mode} value={mode}>
                          {t(`board.sort.${mode}` as MessageKey)}
                        </option>
                      ))}
                    </Select>
                    <Input
                      hint={t("board.doneDaysHint")}
                      label={t("board.doneDays")}
                      min={0}
                      onChange={(event) => setDoneDays(event.target.value)}
                      type="number"
                      value={doneDays}
                    />
                  </Disclosure>
                  <Disclosure className="board-options" label={t("board.chipsLegend")}>
                    <fieldset className="board-settings__chips">
                      <legend>{t("board.chipsLegend")}</legend>
                      {BOARD_CHIPS.map((chip) => (
                        <label key={chip}>
                          <input
                            checked={chips.includes(chip)}
                            onChange={(event) =>
                              setChips(event.target.checked ? [...chips, chip] : chips.filter((item) => item !== chip))
                            }
                            type="checkbox"
                          />
                          {t(`board.chips.${chip}` as MessageKey)}
                        </label>
                      ))}
                      {dimensionFields.map((field) => {
                        const chip = `field:${field.key}` as BoardChip;
                        return (
                          <label key={chip}>
                            <input
                              checked={chips.includes(chip)}
                              onChange={(event) =>
                                setChips(
                                  event.target.checked ? [...chips, chip] : chips.filter((item) => item !== chip),
                                )
                              }
                              type="checkbox"
                            />
                            {field.name}
                          </label>
                        );
                      })}
                    </fieldset>
                  </Disclosure>
                  <details className="board-settings__advanced board-options">
                    <summary>{locale === "ru" ? "Свои фильтры и дорожки TQL" : "Lane and chip filters"}</summary>
                    <FilterList
                      label={t("board.tqlLanes")}
                      onChange={(next) => {
                        editGeneral();
                        setTqlLanes(next);
                      }}
                      value={tqlLanes}
                    />
                    <FilterList
                      label={t("board.tqlChips")}
                      onChange={(next) => {
                        editGeneral();
                        setTqlChips(next);
                      }}
                      value={tqlChips}
                    />
                  </details>
                </fieldset>

                {board.kind !== "mine" ? (
                  <details className="board-settings__danger">
                    <summary>{locale === "ru" ? "Удаление доски" : "Board deletion"}</summary>
                    <Button
                      disabled={busy}
                      variant="danger"
                      onClick={() => {
                        setSaved(null);
                        remove.reset();
                        setConfirmDelete(true);
                      }}
                    >
                      {t("board.delete")}
                    </Button>
                  </details>
                ) : null}
              </form>
            ),
          },
          {
            id: "zones",
            label: t("board.zones"),
            content: (
              <div className="board-zones-editor">
                <fieldset className="board-settings__fields" disabled={busy} aria-busy={busy}>
                  <p className="board-hint">
                    {locale === "ru"
                      ? "Перетащите зону за ручку слева. Для вложения отпустите её в центре группы. Стрелки меняют порядок внутри группы."
                      : "Drag the grip: top and bottom place before or after; the middle nests inside a group. Use ↑ ↓ to move among siblings. Open a column to edit statuses and limits."}
                  </p>
                  {unmapped.length ? (
                    <Banner
                      tone="warning"
                      title={locale === "ru" ? "Статусы без колонки" : "Statuses without a column"}
                      description={unmapped.join(", ")}
                    />
                  ) : null}
                  {types.isError || schemeQueries.some((query) => query.isError) ? (
                    <Banner
                      tone="error"
                      title={errorText(types.error ?? schemeQueries.find((query) => query.isError)?.error)}
                      actions={
                        <Button
                          onClick={() => {
                            void types.refetch();
                            schemeQueries.forEach((query) => void query.refetch());
                          }}
                        >
                          {locale === "ru" ? "Повторить загрузку схем" : "Retry schemes"}
                        </Button>
                      }
                    />
                  ) : null}
                  <div className="board-settings__schemes">
                    {workflows.map((card) => (
                      <Link
                        key={`${card.typeId}:${card.spaceId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        to={`/types/${encodeURIComponent(card.typeId)}/scheme${card.spaceId ? "?space=" + encodeURIComponent(card.spaceId) : ""}`}
                      >
                        {locale === "ru" ? "Схема" : "Scheme"}:{" "}
                        {types.data?.items.find((type) => type.id === card.typeId)?.name ?? card.typeId}
                        {card.spaceId && board.owner.kind === "space" && board.owner.spaceId === card.spaceId
                          ? ` · ${board.owner.spaceName}`
                          : ""}
                      </Link>
                    ))}
                    {!workflows.length ? (
                      <p className="board-hint">
                        {locale === "ru"
                          ? "Нет карточек для определения применимой схемы. Существующие статусы сохранены."
                          : "No tickets identify an applicable scheme. Existing statuses are preserved."}
                      </p>
                    ) : null}
                  </div>
                  <p className="board-zone-order__announcement" role="status" aria-live="polite">
                    {moveAnnouncement}
                  </p>
                  <div className="board-settings__zone-list">
                    {orderedZones(zones).map((zone) => {
                      const index = zones.findIndex((item) => item.id === zone.id);
                      const zoneColor =
                        zone.color ?? automaticZoneColor(zone.statuses, Object.values(data.schemes ?? {}).flat());
                      const target = dropTarget?.id === zone.id ? dropTarget : null;
                      return (
                        <section
                          className={`board-settings__zone board-zone-order${draggedZone === zone.id ? " board-zone-order--dragging" : ""}`}
                          key={zone.id}
                          style={{ "--zone-depth": zoneDepth(zones, zone.id) } as CSSProperties}
                          data-drop-placement={target?.placement}
                        >
                          {target ? (
                            <div className="board-zone-order__target">{targetLabel(target.placement, zone.name)}</div>
                          ) : null}
                          <div
                            className="board-zone-order__header"
                            onDragOver={(event) => {
                              if (busy || !draggedZone || !canTarget(draggedZone, zone.id)) return;
                              event.preventDefault();
                              event.dataTransfer.dropEffect = "move";
                              const rect = event.currentTarget.getBoundingClientRect();
                              const ratio = (event.clientY - rect.top) / rect.height;
                              const placement = ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
                              setDropTarget({ id: zone.id, placement });
                            }}
                            onDragLeave={(event) => {
                              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                                setDropTarget(null);
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              if (draggedZone && target && canTarget(draggedZone, zone.id)) {
                                applyMove(moveZone(zones, draggedZone, zone.id, target.placement), draggedZone);
                              }
                              setDraggedZone(null);
                              setDropTarget(null);
                            }}
                          >
                            <button
                              type="button"
                              className="board-zone-order__grip"
                              draggable={!busy}
                              disabled={busy}
                              tabIndex={-1}
                              aria-label={locale === "ru" ? `Перетащить: ${zone.name}` : `Drag: ${zone.name}`}
                              title={
                                locale === "ru"
                                  ? "Перетащить зону с дочерними колонками"
                                  : "Drag zone with its children"
                              }
                              onDragStart={(event) => {
                                event.dataTransfer.setData("text/plain", zone.id);
                                event.dataTransfer.effectAllowed = "move";
                                setDraggedZone(zone.id);
                              }}
                              onDragEnd={() => {
                                setDraggedZone(null);
                                setDropTarget(null);
                              }}
                            >
                              <svg aria-hidden="true" width="18" height="24" viewBox="0 0 18 24">
                                <g fill="currentColor">
                                  {[6, 12, 18].flatMap((y) =>
                                    [6, 12].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" />),
                                  )}
                                </g>
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="board-settings__zone-summary"
                              aria-expanded={expandedZone === zone.id}
                              onClick={() => {
                                setExpandedZone(expandedZone === zone.id ? null : zone.id);
                                setStatusSearch("");
                              }}
                            >
                              <strong>
                                <span
                                  className="board-zone__accent"
                                  aria-hidden="true"
                                  style={{ backgroundColor: zoneColor }}
                                />
                                {zone.name}
                              </strong>
                              <span>
                                {zone.statuses.join(", ") ||
                                  (zones.some((child) => child.parentId === zone.id)
                                    ? locale === "ru"
                                      ? "Группа колонок"
                                      : "Column group"
                                    : locale === "ru"
                                      ? "Без статусов"
                                      : "No statuses")}
                              </span>
                              {zone.wipLimit ? (
                                <span>
                                  {locale === "ru" ? "Лимит" : "Limit"}: {zone.wipLimit}
                                </span>
                              ) : null}
                            </button>
                            <div className="board-zone-order__buttons">
                              {([-1, 1] as const).map((delta) => (
                                <button
                                  key={delta}
                                  type="button"
                                  disabled={busy || shiftZone(zones, zone.id, delta) === zones}
                                  aria-label={`${locale === "ru" ? (delta === -1 ? "Выше" : "Ниже") : delta === -1 ? "Move up" : "Move down"}: ${zone.name}`}
                                  onClick={() => applyMove(shiftZone(zones, zone.id, delta), zone.id)}
                                >
                                  {delta === -1 ? "↑" : "↓"}
                                </button>
                              ))}
                            </div>
                          </div>
                          {expandedZone === zone.id ? (
                            <div className="board-settings__zone-fields">
                              <Input
                                label={t("board.zoneName")}
                                value={zone.name}
                                onChange={(event) => patchZone(index, { name: event.target.value })}
                              />
                              <div className="board-zone-color">
                                <label>
                                  <input
                                    type="color"
                                    value={zoneColor}
                                    disabled={busy}
                                    onChange={(event) => patchZone(index, { color: event.target.value })}
                                  />
                                  {locale === "ru" ? "Цвет зоны" : "Zone colour"}
                                </label>
                                <button
                                  type="button"
                                  disabled={busy || !zone.color}
                                  onClick={() => patchZone(index, { color: null })}
                                >
                                  {locale === "ru"
                                    ? zone.color
                                      ? "Вернуть автоцвет"
                                      : "Авто"
                                    : zone.color
                                      ? "Reset to automatic"
                                      : "Auto"}
                                </button>
                              </div>
                              <Select
                                label={t("board.zoneParent")}
                                value={zone.parentId ?? ""}
                                onChange={(event) => patchZone(index, { parentId: event.target.value || null })}
                              >
                                <option value="">{t("board.zoneRoot")}</option>
                                {zones
                                  .filter((item) => canTarget(zone.id, item.id))
                                  .map((item) => (
                                    <option key={item.id} value={item.id}>
                                      {item.name}
                                    </option>
                                  ))}
                              </Select>
                              <fieldset className="board-settings__statuses">
                                <legend>{t("board.zoneStatuses")}</legend>
                                <Input
                                  label={locale === "ru" ? "Поиск статуса" : "Search statuses"}
                                  value={statusSearch}
                                  onChange={(event) => setStatusSearch(event.target.value)}
                                />
                                {[...new Set([...statusNames, ...zone.statuses])]
                                  .filter((status) =>
                                    status.toLocaleLowerCase().includes(statusSearch.toLocaleLowerCase()),
                                  )
                                  .map((status) => (
                                    <label key={status}>
                                      <input
                                        type="checkbox"
                                        checked={zone.statuses.includes(status)}
                                        onChange={(event) =>
                                          patchZone(index, {
                                            statuses: event.target.checked
                                              ? [...zone.statuses, status]
                                              : zone.statuses.filter((item) => item !== status),
                                          })
                                        }
                                      />
                                      {status}
                                      {!statusNames.includes(status)
                                        ? locale === "ru"
                                          ? " (вне схемы)"
                                          : " (outside scheme)"
                                        : ""}
                                    </label>
                                  ))}
                              </fieldset>
                              <Input
                                label={t("board.zoneWip")}
                                min={1}
                                type="number"
                                value={zone.wipLimit ?? ""}
                                onChange={(event) => patchZone(index, { wipLimit: Number(event.target.value) || null })}
                              />
                              <Button
                                variant="ghost"
                                className="board-zone-remove"
                                aria-label={t("board.zoneRemove", { zone: zone.name })}
                                onClick={() => {
                                  editZones();
                                  setZones(
                                    zones
                                      .filter((_, at) => at !== index)
                                      .map((item) =>
                                        item.parentId === zone.id ? { ...item, parentId: zone.parentId } : item,
                                      ),
                                  );
                                }}
                              >
                                {t("common.delete")}
                              </Button>
                            </div>
                          ) : null}
                        </section>
                      );
                    })}
                  </div>
                  <div className="board-settings__actions">
                    <Button
                      onClick={() => {
                        editZones();
                        const id = `zone-${Date.now().toString(36)}`;
                        setExpandedZone(id);
                        setZones([
                          ...zones,
                          {
                            id,
                            name: t("board.zoneNew"),
                            parentId: null,
                            statuses: [],

                            wipLimit: null,
                          },
                        ]);
                      }}
                      variant="secondary"
                    >
                      <Plus aria-hidden="true" size={16} />
                      {t("board.zoneAdd")}
                    </Button>
                  </div>
                </fieldset>
              </div>
            ),
          },
          ...(data.wip
            ? [
                {
                  id: "workload",
                  label: locale === "en" ? "Limits" : "Лимиты",
                  content: <WipBoardSettings data={data} />,
                },
              ]
            : []),
          ...(board.owner.kind === "space"
            ? [
                {
                  id: "templates",
                  label: locale === "en" ? "Template" : "Шаблон",
                  content: (
                    <BoardTemplatePanel
                      boardId={board.id}
                      canEdit={board.canEdit}
                      spaceId={board.owner.kind === "space" ? board.owner.spaceId : undefined}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      <footer className="board-settings__footer">
        {section === "general" && update.isError ? (
          <Banner tone="error" title={errorText(update.error)} />
        ) : section === "general" && saved === "general" ? (
          <Banner tone="success" title={t("board.saved")} />
        ) : null}
        {section === "zones" && zonesSave.isError ? (
          <Banner
            tone="error"
            title={errorText(zonesSave.error)}
            description={(zonesSave.error as { problem?: { errors?: { message: string }[] } }).problem?.errors
              ?.map((item) => item.message)
              .join("; ")}
          />
        ) : section === "zones" && saved === "zones" ? (
          <Banner tone="success" title={t("board.saved")} />
        ) : null}
        <div className="board-settings__actions">
          {section === "general" ? (
            <Button
              disabled={busy}
              loading={update.isPending}
              onClick={() => {
                const form = document.getElementById(`board-settings-${board.id}`) as HTMLFormElement | null;
                form?.requestSubmit();
              }}
            >
              {t("common.save")}
            </Button>
          ) : section === "zones" ? (
            <Button disabled={busy} loading={zonesSave.isPending} onClick={saveZones}>
              {t("board.zonesSave")}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={requestClose} variant="ghost">
            {t("board.close")}
          </Button>
        </div>
      </footer>
    </Card>
  );
}

/** Дорожки или чипы-фильтры TQL: название и запрос; запрос проверяет тот же разборщик при сохранении. */
function FilterList({
  label,
  value,
  onChange,
}: {
  label: string;
  value: BoardFilter[];
  onChange(next: BoardFilter[]): void;
}) {
  const { t } = useI18n();
  const patch = (index: number, change: Partial<BoardFilter>) =>
    onChange(value.map((item, at) => (at === index ? { ...item, ...change } : item)));
  return (
    <fieldset className="board-settings__filters">
      <legend>{label}</legend>
      {value.map((item, index) => (
        <div className="board-settings__filter" key={item.id}>
          <input
            aria-label={`${label}: ${t("board.filterName")}`}
            className="ui-input"
            onChange={(event) => patch(index, { name: event.target.value })}
            placeholder={t("board.filterName")}
            value={item.name}
          />
          <input
            aria-label={`${label}: ${t("board.filterQuery")}`}
            className="ui-input"
            onChange={(event) => patch(index, { query: event.target.value })}
            placeholder="priority = Urgent"
            value={item.query}
          />
          <button
            aria-label={t("board.filterRemove", { name: item.name })}
            className="ui-icon-button"
            onClick={() => onChange(value.filter((_, at) => at !== index))}
            type="button"
          >
            <TrashIcon aria-hidden="true" size={16} />
          </button>
          <FilterTemplates
            query={item.query}
            onApply={(query, filter) => patch(index, { query, name: item.name.trim() ? item.name : filter.name })}
          />
        </div>
      ))}
      <Button
        onClick={() => onChange([...value, { id: `f-${Date.now().toString(36)}`, name: "", query: "" }])}
        variant="secondary"
      >
        <Plus aria-hidden="true" size={16} />
        {t("board.filterAdd")}
      </Button>
    </fieldset>
  );
}
