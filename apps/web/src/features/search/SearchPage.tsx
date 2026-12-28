import { usePackageSelection } from "../consolidation/package-selection";
import { PackageSelectionBar } from "../consolidation/PackageSelectionBar";
import { TicketResultTable } from "../tickets/TicketResultTable";
import { boardSelectionQuery } from "../boards/selection-query";
import { ConsolidationActions } from "../consolidation/ConsolidationActions";
import { BulkEpicLink } from "./BulkEpicLink";
import "./bulk-epic.css";
import { FilterTemplates } from "./FilterTemplates";
import { MechanicHint } from "../onboarding/MechanicHint";
import { Bell, BellSlash, FloppyDisk, MagnifyingGlass, ShareNetwork, Trash, UserCircle } from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { checkTql } from "@yourtask/contracts";
import type { SavedFilter, SavedFilterSubscription, TicketSummary, TqlProblem } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import {
  useDeleteFilter,
  useFilters,
  useSaveFilter,
  useSearch,
  useSpaces,
  useTicketTypes,
  useVocabulary,
} from "../../api/hooks";
import { Badge, Button, Card, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { TypeMark } from "../setup/shared";
import { QueryEditor } from "./QueryEditor";

const SEARCH_PRESETS: { title: MessageKey; description: MessageKey; query: string }[] = [
  {
    title: "search.preset.mineActive.title",
    description: "search.preset.mineActive.description",
    query: "assignee = me() AND statusCategory = active ORDER BY updated DESC",
  },
  {
    title: "search.preset.overdue.title",
    description: "search.preset.overdue.description",
    query: "due < today() AND statusCategory != done ORDER BY due ASC",
  },
  {
    title: "search.preset.unassigned.title",
    description: "search.preset.unassigned.description",
    query: "assignee is empty AND statusCategory != done ORDER BY priority DESC",
  },
  {
    title: "search.preset.recentlyUpdated.title",
    description: "search.preset.recentlyUpdated.description",
    query: "updated >= daysAgo(7) ORDER BY updated DESC",
  },
  {
    title: "search.preset.activeBugs.title",
    description: "search.preset.activeBugs.description",
    query: "type = bug AND statusCategory = active ORDER BY priority DESC",
  },
  {
    title: "search.preset.recentlyCreated.title",
    description: "search.preset.recentlyCreated.description",
    query: "created >= daysAgo(14) ORDER BY created DESC",
  },
  {
    title: "search.preset.text.title",
    description: "search.preset.text.description",
    query: 'text ~ "камера"',
  },
];

/**
 * Поиск (R-2.28; YT-15): запрос TQL чипами или текстом, полнотекст, сохранённые фильтры — личные и общие.
 * Результат и счётчик всегда в пределах прав пользователя — это решает сервер.
 */
export function SearchPage() {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const [params, setParams] = useSearchParams();
  const spaces = useSpaces();
  const vocabulary = useVocabulary();
  const spaceSlug = params.get("space") ?? "";
  const space = spaces.data?.items.find((item) => item.slug === spaceSlug);
  const applied = params.get("q") ?? "";
  const [draft, setDraft] = useState(applied);
  useEffect(() => setDraft(applied), [applied]);
  const resultLimit = [20, 100, 500].includes(Number(params.get("limit"))) ? Number(params.get("limit")) : 100;
  const resultOffset = Math.max(0, Math.floor(Number(params.get("offset")) || 0));
  const result = useSearch(applied, space?.id ?? "", resultLimit, resultOffset);
  // Reordering the same cohort must preserve table state and pending URL writes.
  const checkedSelection = checkTql(applied, {
    customFields: vocabulary.data?.customFields.map((field) => field.key) ?? [],
  });
  const selectionKey = JSON.stringify([space?.id ?? "", checkedSelection.ok ? checkedSelection.query.where : applied]);
  const treeSpace = space ?? spaces.data?.items.find((item) => item.id === result.data?.items[0]?.spaceId);
  const returnTo = params.get("returnTo") ?? "";
  const boardReturn = /^\/boards\/[A-Za-z0-9_-]+(?:\?.*)?$/.test(returnTo) ? returnTo : null;
  const packageQuery = (() => {
    try {
      return space
        ? boardSelectionQuery(
            `space = ${JSON.stringify(space.id)}`,
            applied,
            vocabulary.data?.customFields.map((field) => field.key) ?? [],
          )
        : applied;
    } catch {
      return undefined;
    }
  })();
  const filters = useFilters(space?.id ?? "");
  const save = useSaveFilter();
  const remove = useDeleteFilter();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const canShare = Boolean(space?.rights.includes("boards_space"));

  const run = (q: string, slug = spaceSlug) => {
    const next = new URLSearchParams(params);
    next.delete("offset");
    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");
    if (slug) next.set("space", slug);
    else next.delete("space");
    setParams(next);
  };
  const serverProblem =
    result.error instanceof ApiError && result.error.code === "tql_invalid"
      ? (result.error.problem?.tql as TqlProblem)
      : null;
  const personal = (filters.data?.items ?? []).filter((item) => !item.shared);
  const common = (filters.data?.items ?? []).filter((item) => item.shared);

  return (
    <section className="page search-page">
      <header className="page-header">
        <h1>
          <MagnifyingGlass aria-hidden="true" size={24} /> {t("search.title")}
        </h1>
        <p className="ui-field__hint">{t("search.lead")}</p>
      </header>
      {boardReturn && <Link to={boardReturn}>{t("common.back")}</Link>}
      <div className="search-layout">
        <div className="search-main">
          <Card className="form-stack">
            <MechanicHint compact id="filters" />
            <Select
              label={t("search.space")}
              onChange={(event) => {
                setShared(false);
                run(draft, event.target.value);
              }}
              value={spaceSlug}
            >
              <option value="">{t("search.allSpaces")}</option>
              {(spaces.data?.items ?? []).map((item) => (
                <option key={item.id} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </Select>
            <FilterTemplates
              query={draft}
              pickerOnly
              spaceId={space?.id}
              onApply={(query, filter) => {
                setDraft(query);
                setShared(false);
                const scope = spaces.data?.items.find((s) => s.id === filter.spaceId);
                if (scope && scope.slug !== spaceSlug) run(query, scope.slug);
              }}
            />
            <QueryEditor
              onChange={setDraft}
              onSubmit={run}
              serverProblem={draft === applied ? serverProblem : null}
              value={draft}
              vocabulary={vocabulary.data}
            />
            <div className="page-actions">
              <Button onClick={() => run(draft)} type="button">
                <MagnifyingGlass aria-hidden="true" size={16} /> {t("search.run")}
              </Button>
            </div>
            {draft.trim() && (draft !== applied || !serverProblem) ? (
              <form
                className="inline-form search-save"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  if (!name.trim()) return;
                  save.mutate(
                    { name: name.trim(), query: draft.trim(), shared: shared && canShare, spaceId: space?.id ?? null },
                    {
                      onSuccess: (filter) => {
                        setName("");
                        setNotice(t(filter.shared ? "search.savedShared" : "search.saved", { name: filter.name }));
                      },
                    },
                  );
                }}
              >
                <Input
                  label={t("search.filterName")}
                  maxLength={200}
                  onChange={(event) => setName(event.target.value)}
                  value={name}
                />
                <label className="checkbox-inline">
                  <input
                    checked={shared && canShare}
                    disabled={!canShare}
                    onChange={(event) => setShared(event.target.checked)}
                    type="checkbox"
                  />
                  {space ? t("search.forEveryone", { space: space.name }) : t("search.forEveryoneNoSpace")}
                </label>
                <Button disabled={!name.trim()} loading={save.isPending} type="submit" variant="secondary">
                  <FloppyDisk aria-hidden="true" size={16} /> {t("search.save")}
                </Button>
              </form>
            ) : null}
            {save.isError ? <Notice error={errorText(save.error)} onDismiss={() => save.reset()} /> : null}
            {notice ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
          </Card>
          {result.isFetching && !result.data ? <Loading /> : null}
          {result.isError && !serverProblem ? (
            <ErrorState error={result.error} onRetry={() => void result.refetch()} />
          ) : null}
          {applied && result.data && !serverProblem ? (
            <section aria-label={t("search.results")} className="search-results">
              <p className="search-results__count" role="status">
                {t("search.found", { count: result.data.total, ms: result.data.tookMs })}
                {result.data.total > result.data.items.length
                  ? ` · ${t("search.shown", { count: result.data.items.length })}`
                  : ""}
              </p>
              <div className="page-actions">
                <Select
                  label={t("table.title")}
                  value={params.get("view") === "table" ? "table" : "list"}
                  onChange={(event) => {
                    const next = new URLSearchParams(params);
                    next.set("view", event.target.value);
                    setParams(next, { replace: true });
                  }}
                >
                  <option value="list">{t("search.results")}</option>
                  <option value="table">{t("table.title")}</option>
                </Select>
                <Select
                  label={t("table.rows")}
                  value={String(resultLimit)}
                  onChange={(event) => {
                    const next = new URLSearchParams(params);
                    next.set("limit", event.target.value);
                    next.delete("offset");
                    setParams(next, { replace: true });
                  }}
                >
                  <option value="20">20</option>
                  <option value="100">100</option>
                  <option value="500">500</option>
                </Select>
                {boardReturn && <Link to={boardReturn}>{t("table.board")}</Link>}
                {treeSpace && (
                  <Link
                    to={`/spaces/${treeSpace.slug}/tree?q=${encodeURIComponent(packageQuery ?? applied)}&queryScope=filter`}
                  >
                    {t("table.tree")}
                  </Link>
                )}
              </div>
              <nav className="page-actions" aria-label={t("search.results")}>
                <Button
                  variant="secondary"
                  disabled={!resultOffset || result.isFetching}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.set("offset", String(Math.max(0, resultOffset - resultLimit)));
                    setParams(next);
                  }}
                  aria-label={locale === "ru" ? "Предыдущая страница" : "Previous page"}
                >
                  {locale === "ru" ? "Назад" : "Previous"}
                </Button>
                <span>
                  {result.data.total ? resultOffset + 1 : 0}–
                  {Math.min(resultOffset + result.data.items.length, result.data.total)} / {result.data.total}
                </span>
                <Button
                  variant="secondary"
                  disabled={result.isFetching || resultOffset + resultLimit >= result.data.total}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.set("offset", String(resultOffset + resultLimit));
                    setParams(next);
                  }}
                  aria-label={locale === "ru" ? "Следующая страница" : "Next page"}
                >
                  {locale === "ru" ? "Далее" : "Next"}
                </Button>
              </nav>
              <BulkResults
                key={selectionKey}
                items={result.data.items}
                query={packageQuery}
                context={selectionKey}
                total={result.data.total}
                busy={result.isFetching}
              />
            </section>
          ) : null}
          {!applied ? (
            <Card className="empty-state">
              <MagnifyingGlass aria-hidden="true" size={32} />
              <h2>{t("search.empty")}</h2>
              <p className="ui-field__hint">{t("search.presetsHint")}</p>
              <ul className="tql-presets">
                {SEARCH_PRESETS.map((preset) => (
                  <li key={preset.title}>
                    <button className="tql-preset" onClick={() => setDraft(preset.query)} type="button">
                      <strong>{t(preset.title)}</strong>
                      <span>{t(preset.description)}</span>
                      <code>{preset.query}</code>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
        <aside aria-label={t("search.filters")} className="search-side">
          <FilterList
            icon={<UserCircle aria-hidden="true" size={16} />}
            items={personal}
            onOpen={(filter) =>
              run(filter.query, spaces.data?.items.find((item) => item.id === filter.spaceId)?.slug ?? spaceSlug)
            }
            onRemove={(filter) => remove.mutate(filter.id)}
            title={t("search.mine")}
          />
          <FilterList
            icon={<ShareNetwork aria-hidden="true" size={16} />}
            items={common}
            onOpen={(filter) =>
              run(filter.query, spaces.data?.items.find((item) => item.id === filter.spaceId)?.slug ?? spaceSlug)
            }
            onRemove={(filter) => remove.mutate(filter.id)}
            title={t("search.shared")}
          />
        </aside>
      </div>
    </section>
  );
}

function FilterList({
  title,
  icon,
  items,
  onOpen,
  onRemove,
}: {
  title: string;
  icon: ReactNode;
  items: SavedFilter[];
  onOpen(filter: SavedFilter): void;
  onRemove(filter: SavedFilter): void;
}) {
  const { t } = useI18n();
  return (
    <Card className="saved-filters">
      <h2 className="ui-eyebrow">
        {icon} {title}
      </h2>
      {items.length ? (
        <ul>
          {items.map((filter) => (
            <li key={filter.id}>
              <button
                className="link-button saved-filters__open"
                onClick={() => onOpen(filter)}
                title={filter.query}
                type="button"
              >
                {filter.name}
              </button>
              {filter.shared && filter.owner ? <span className="ui-field__hint"> · {filter.owner.name}</span> : null}
              <FilterSubscription filter={filter} />
              {filter.canEdit ? (
                <button
                  aria-label={t("search.deleteFilter", { name: filter.name })}
                  className="ui-icon-button"
                  onClick={() => onRemove(filter)}
                  type="button"
                >
                  <Trash aria-hidden="true" size={14} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ui-field__hint">{t("search.noFilters")}</p>
      )}
    </Card>
  );
}

function FilterSubscription({ filter }: { filter: SavedFilter }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const subscription = useMutation({
    mutationFn: () =>
      api<SavedFilterSubscription>(`/api/v1/filters/${encodeURIComponent(filter.id)}/subscription`, {
        method: filter.subscribed ? "DELETE" : "PUT",
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["search", "filters"] }),
  });
  const label = t(filter.subscribed ? "search.unsubscribeFilter" : "search.subscribeFilter", { name: filter.name });
  return (
    <span className="saved-filters__subscription">
      <button
        aria-label={label}
        aria-pressed={Boolean(filter.subscribed)}
        className="ui-icon-button"
        disabled={subscription.isPending}
        onClick={() => subscription.mutate()}
        title={label}
        type="button"
      >
        {filter.subscribed ? (
          <Bell aria-hidden="true" size={16} weight="fill" />
        ) : (
          <BellSlash aria-hidden="true" size={16} />
        )}
      </button>
      {subscription.isError ? (
        <span className="ui-field__error" role="alert">
          {errorText(subscription.error)}
        </span>
      ) : null}
    </span>
  );
}

type Found = TicketSummary & { spaceId: string };

/**
 * Массовая правка найденного (R-3.1, YT-18): выбрать тикеты → статус, приоритет или исполнитель для всех сразу.
 * Всё или ничего; уведомления — одно сообщение на получателя за всю операцию (R-2.27).
 */
function BulkResults({
  items,
  query,
  context,
  total,
  busy,
}: {
  items: Found[];
  query?: string | undefined;
  context: string;
  total: number;
  busy: boolean;
}) {
  const selection = usePackageSelection(context, query);
  const selected = new Set(
    selection.all ? items.filter((item) => selection.selected(item.key)).map((item) => item.key) : selection.keys,
  );
  const editable = items.filter((item) => !item.titleOnly && item.permissions?.bulk !== false);
  return (
    <>
      <PackageSelectionBar
        selection={selection}
        pageKeys={busy ? [] : editable.map((item) => item.key)}
        total={total}
        queryAvailable={query !== undefined}
      />
      <ConsolidationActions
        keys={selection.keys}
        query={query}
        selectionOverride={selection.selection}
        initialAction="edit"
        onComplete={selection.clear}
      />
      <BulkEpicLink keys={selection.keys} onComplete={selection.clear} />
      <div inert={busy} aria-busy={busy}>
        <SearchResultPresentation items={items} onToggle={selection.toggle} selected={selected} query={query} />
      </div>
    </>
  );
}

function SearchResultPresentation({
  items,
  selected,
  onToggle,
  query,
}: {
  items: Found[];
  selected: Set<string>;
  onToggle(key: string): void;
  query?: string | undefined;
}) {
  const [params] = useSearchParams();
  return params.get("view") === "table" ? (
    <TicketResultTable items={items} selected={selected} onToggle={onToggle} query={params.get("q") ?? query ?? ""} />
  ) : (
    <ResultList items={items} onToggle={onToggle} selected={selected} />
  );
}

function ResultList({
  items,
  onPick,
  selected,
  onToggle,
}: {
  items: Found[];
  onPick?: () => void;
  selected?: Set<string>;
  onToggle?(key: string): void;
}) {
  const { t } = useI18n();
  const types = useTicketTypes();
  const spaces = useSpaces();
  const typeById = new Map((types.data?.items ?? []).map((type) => [type.id, type]));
  const spaceById = new Map((spaces.data?.items ?? []).map((space) => [space.id, space]));
  return (
    <ul className="search-list">
      {items.map((item) => {
        const type = typeById.get(item.typeId);
        return (
          <li key={item.id}>
            {selected && onToggle && !item.titleOnly ? (
              <input
                aria-label={t("bulk.select", { key: item.key })}
                checked={selected.has(item.key)}
                onChange={() => onToggle(item.key)}
                type="checkbox"
              />
            ) : null}
            {type ? <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} /> : null}
            <Link onClick={onPick} to={`/tickets/${item.key}`}>
              <span className="ticket-key">{item.key}</span> {item.title}
            </Link>
            <span className="ui-field__hint">
              {type?.name} · {spaceById.get(item.spaceId)?.name ?? ""}
              {item.numbers[0] ? ` · № ${item.numbers[0]}` : ""}
            </span>
            {item.archived ? <Badge variant="neutral">archived</Badge> : null}
          </li>
        );
      })}
    </ul>
  );
}
