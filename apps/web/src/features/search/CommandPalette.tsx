import { StudioIcon } from "../../components/StudioIcon";
import { FilterTemplates } from "./FilterTemplates";
import { Command, FunnelSimple, MagnifyingGlass, SquaresFour, Ticket as TicketIcon } from "@phosphor-icons/react";
import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Ticket, TqlProblem } from "@yourtask/contracts";
import { useBoards } from "../../api/boards";
import { ApiError } from "../../api/client";
import { useFilters, useMe, useSearch, useSpaces, useTicket } from "../../api/hooks";
import { Button, Dialog, Input } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { useErrorText } from "../directory/shared";
import { PaletteActions, type PaletteAction } from "./PaletteActions";
import { TqlProblemView } from "./QueryEditor";
import "./command-palette.css";

type Mode = "search" | "help" | PaletteAction;
type Row =
  | { id: string; kind: "action"; label: string; action: PaletteAction; shortcut?: string }
  | { id: string; kind: "board" | "filter" | "ticket"; label: string; href: string; detail?: string };

const actions: { action: PaletteAction; label: MessageKey; shortcut?: string; keywords?: string }[] = [
  { action: "create", label: "tickets.create", shortcut: "C", keywords: "create new создать" },
  { action: "status", label: "palette.changeStatus", shortcut: "S", keywords: "status статус" },
  { action: "assign", label: "ticket.assignMe", shortcut: "A", keywords: "assign назначить" },
  { action: "child", label: "relations.newChild", keywords: "child" },
  { action: "parent", label: "relations.newParent", keywords: "parent" },
];

const kindLabels = {
  action: "palette.action",
  board: "palette.board",
  filter: "palette.filter",
  ticket: "palette.ticket",
} as const;

const kindIcons = { action: Command, board: SquaresFour, filter: FunnelSimple, ticket: TicketIcon };
const normalize = (value: string) => value.trim().toLowerCase().replaceAll("ё", "е");
/** Convert pasted Taiga references locally; imported aliases can legitimately return several tickets. */
export function paletteSearchQuery(query: string): string {
  const pasted = query.trim().match(/^(.+?)\s+\[#(\d+)\]\([^\s]+\)$/u);
  const legacy = pasted ? `${pasted[1]} #${pasted[2]}` : query.trim();
  if (/^.+\s+#\d+$/u.test(legacy)) return `legacyNumber = ${JSON.stringify(legacy)}`;
  if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(legacy)) return `key = ${JSON.stringify(legacy)}`;
  return query;
}

const searchHref = (query: string, space?: string) =>
  `/search?${new URLSearchParams({ q: query, ...(space ? { space } : {}) })}`;
const openKeys = "Ctrl+K / ⌘K";

export function CommandPalette({ spaceId }: { spaceId?: string | undefined }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const location = useLocation();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [mode, setMode] = useState<Mode | null>(null);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const ticketKey = location.pathname.match(/^\/tickets\/([^/]+)\/?$/)?.[1] ?? "";
  const ticket = useTicket(ticketKey).data;
  const me = useMe().data?.user;
  const spaces = useSpaces().data?.items ?? [];
  const boards = useBoards().data?.items ?? [];
  const filters = useFilters("", mode === "search").data?.items ?? [];
  const canCreate = spaces.some((space) => space.rights.includes("create"));
  const canUseTicket = Boolean(ticket?.permissions && !ticket.archived);
  const available: Record<PaletteAction, boolean> = {
    create: canCreate,
    status: canUseTicket && Boolean(ticket?.permissions.status),
    assign:
      canUseTicket && Boolean(ticket?.permissions.assign) && !ticket?.people.assignees.some(({ id }) => id === me?.id),
    child: canCreate && canUseTicket && ticket?.typeId !== "type-absence",
    parent: canCreate && canUseTicket && ticket?.typeId !== "type-absence" && Boolean(ticket?.permissions.move),
  };

  const raw = text.trim();
  const needle = normalize(raw);
  // A complete key uses TQL equality so AOS-418 never opens AOS-4180.
  const request = paletteSearchQuery(query);
  const result = useSearch(mode === "search" ? request : "", "", 8);
  const ready = raw === query && !result.isPlaceholderData;
  const waiting = Boolean(raw && (!ready || (!result.data && result.isFetching)));
  const problem =
    ready && result.error instanceof ApiError && result.error.code === "tql_invalid"
      ? (result.error.problem?.tql as TqlProblem)
      : null;

  const commandRows: Row[] = actions
    .filter(
      ({ action, label, keywords }) => available[action] && normalize(`${t(label)} ${keywords ?? ""}`).includes(needle),
    )
    .map(({ action, label, shortcut }) => ({
      id: `action-${action}`,
      kind: "action",
      label: t(label),
      action,
      ...(shortcut ? { shortcut } : {}),
    }));
  const boardRows: Row[] = boards
    .map((board) => ({
      id: `board-${board.id}`,
      kind: "board" as const,
      label: board.kind === "mine" ? t("boards.mine") : board.name,
      href: `/boards/${encodeURIComponent(board.id)}`,
    }))
    .filter(({ label }) => normalize(label).includes(needle))
    .slice(0, 5);
  const filterRows: Row[] = filters
    .filter((filter) => normalize(filter.name).includes(needle))
    .flatMap((filter) => {
      const space = spaces.find(({ id }) => id === filter.spaceId);
      if (filter.spaceId && !space) return [];
      return [
        {
          id: `filter-${filter.id}`,
          kind: "filter" as const,
          label: filter.name,
          href: searchHref(filter.query, space?.slug),
          ...(space ? { detail: space.name } : {}),
        },
      ];
    })
    .slice(0, 5);
  const ticketRows: Row[] =
    ready && raw
      ? (result.data?.items ?? []).map(({ id, key, title }) => ({
          id: `ticket-${id}`,
          kind: "ticket",
          label: title,
          detail: key,
          href: `/tickets/${encodeURIComponent(key)}`,
        }))
      : [];
  const localRows = [...commandRows, ...boardRows, ...filterRows];
  const exact = localRows.filter(({ label }) => normalize(label) === needle);
  const rows = raw ? [...exact, ...ticketRows, ...localRows.filter((row) => !exact.includes(row))] : localRows;
  const selected = rows.find(({ id }) => id === activeId) ?? rows[0];
  const selectedDomId = selected ? `${listId}-${selected.id}` : undefined;

  function close() {
    setMode(null);
    setText("");
    setQuery("");
    setActiveId(null);
    setSubmitted(false);
  }

  function choose(row: Row | undefined) {
    if (row?.kind === "action") {
      setMode(row.action);
      setSubmitted(false);
      return;
    }
    if (row || raw) navigate(row?.href ?? searchHref(raw));
    close();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waiting && !activeId && selected?.kind !== "ticket" && !exact.length) {
      setSubmitted(true);
      return;
    }
    choose(selected);
  }

  const finishSearch = useEffectEvent(() => choose(selected));
  useEffect(() => {
    if (submitted && !waiting && mode === "search") finishSearch();
  }, [mode, submitted, waiting]);

  useEffect(() => {
    if (mode !== "search") return;
    const timer = window.setTimeout(() => setQuery(raw), submitted ? 0 : 140);
    return () => window.clearTimeout(timer);
  }, [mode, raw, submitted]);

  useEffect(() => {
    if (mode === "search") input.current?.focus();
  }, [mode]);

  useEffect(() => {
    if (mode === "search" && activeId && selectedDomId)
      document.getElementById(selectedDomId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, mode, selectedDomId]);

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey) return;
    if (mode !== null) return;
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey !== event.metaKey && !event.shiftKey && (event.code === "KeyK" || key === "k")) {
      event.preventDefault();
      setMode("search");
      return;
    }
    if (
      event.ctrlKey ||
      event.metaKey ||
      (event.target instanceof Element &&
        event.target.closest(
          'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]',
        ))
    )
      return;

    const action = actions.find(
      ({ shortcut }) => shortcut && (event.code === `Key${shortcut}` || key === shortcut.toLowerCase()),
    )?.action;
    const next = event.key === "?" ? "help" : !event.shiftKey && action && available[action] ? action : null;
    if (next) {
      event.preventDefault();
      setMode(next);
    }
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => shortcut(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const title = mode === "help" ? t("palette.shortcuts") : t("palette.title");
  const shortcutRows: { keys: string; label: MessageKey }[] = [
    { keys: openKeys, label: "palette.title" },
    { keys: "?", label: "palette.shortcuts" },
    ...actions.flatMap(({ label, shortcut }) => (shortcut ? [{ keys: shortcut, label }] : [])),
    { keys: "↑ / ↓", label: "palette.select" },
    { keys: "Enter", label: "palette.activate" },
    { keys: "Esc", label: "palette.dismiss" },
  ];

  return (
    <>
      <button
        aria-keyshortcuts="Control+K Meta+K"
        aria-label={t("palette.title")}
        className="ui-icon-button palette-trigger"
        onClick={() => setMode("search")}
        title={`${t("palette.title")} (${openKeys})`}
        type="button"
      >
        <StudioIcon name="MagnifyingGlass" size={18} />
        <span>{t("shell.search")}</span>
        <kbd>Ctrl K</kbd>
      </button>
      <Dialog
        className={
          mode === "child" || mode === "parent" ? "command-palette command-palette--related" : "command-palette"
        }
        initialFocus={input}
        onClose={close}
        open={mode !== null}
        title={title}
      >
        {mode === "search" ? (
          <form className="form-stack" onSubmit={submit}>
            <Input
              aria-activedescendant={selectedDomId}
              aria-autocomplete="list"
              aria-controls={listId}
              aria-expanded={rows.length > 0}
              autoComplete="off"
              label={t("palette.label")}
              maxLength={4000}
              onChange={(event) => {
                setText(event.target.value);
                setActiveId(null);
                setSubmitted(false);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !rows.length) return;
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                event.preventDefault();
                const index = rows.findIndex(({ id }) => id === selected?.id);
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActiveId(rows[(index + step + rows.length) % rows.length]?.id ?? null);
                setSubmitted(false);
              }}
              placeholder={t("palette.placeholder")}
              ref={input}
              role="combobox"
              value={text}
            />
            <FilterTemplates
              query={text}
              onApply={(q) => {
                setText(q);
                setActiveId(null);
                setSubmitted(false);
                input.current?.focus();
              }}
            />
            {problem ? <TqlProblemView problem={problem} text={query} /> : null}
            {ready && result.error && !problem ? <p role="alert">{errorText(result.error)}</p> : null}
            <ul aria-label={t("search.results")} className="palette-options" id={listId} role="listbox">
              {rows.map((row) => {
                const Icon = kindIcons[row.kind];
                return (
                  <li
                    aria-selected={row.id === selected?.id}
                    className="palette-option"
                    id={`${listId}-${row.id}`}
                    key={row.id}
                    onClick={() => choose(row)}
                    onMouseDown={(event) => event.preventDefault()}
                    role="option"
                  >
                    <Icon aria-hidden="true" size={17} />
                    <span className="palette-option__label">
                      {row.kind !== "action" && row.detail ? (
                        <span className="ui-field__hint">{row.detail} </span>
                      ) : null}
                      {row.label}
                    </span>
                    {row.kind === "action" && row.shortcut ? (
                      <kbd>{row.shortcut}</kbd>
                    ) : (
                      <span className="ui-field__hint">{t(kindLabels[row.kind])}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            {waiting ? (
              <p className="ui-field__hint" role="status">
                {t("palette.searching")}
              </p>
            ) : null}
            {!waiting && !rows.length && !result.error ? (
              <p className="ui-field__hint" role="status">
                {t("palette.noResults")}
              </p>
            ) : null}
            <div className="palette-footer">
              <span className="ui-field__hint">{t("palette.hint")}</span>
              {raw ? (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    navigate(searchHref(raw));
                    close();
                  }}
                >
                  <MagnifyingGlass aria-hidden="true" size={14} /> {t("palette.all")}
                </Button>
              ) : null}
              <Button variant="ghost" type="button" onClick={() => setMode("help")}>
                <kbd>?</kbd> {t("palette.shortcuts")}
              </Button>
            </div>
          </form>
        ) : mode === "help" ? (
          <dl className="palette-shortcuts">
            {shortcutRows.map(({ keys, label }) => (
              <div key={keys}>
                <dt>{t(label)}</dt>
                <dd>
                  <kbd>{keys}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        ) : mode ? (
          <PaletteActions
            action={mode}
            key={mode}
            ticket={ticket?.permissions ? ticket : undefined}
            spaceId={ticket?.spaceId ?? spaceId}
            onDone={(updated: Ticket, openTicket: boolean) => {
              if (openTicket) navigate(`/tickets/${encodeURIComponent(updated.key)}`);
              close();
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}
