import { FunnelSimple, PencilSimple, Plus, X } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVocabulary } from "../../api/hooks";
import { api, ApiError } from "../../api/client";
import { Button, Dialog, Input } from "../../components/ui";
import { ButtonMenu } from "../../components/ui/ButtonMenu";
import { useI18n } from "../../i18n";
import { QueryEditor } from "../search/QueryEditor";
import { Notice, useErrorText } from "../directory/shared";

type Filter = { id: string; name: string; query: string; originBoardId?: string; spaceId?: string; version?: number };
const catalogPath = "/api/v1/board-filter-catalog";

function useRefreshFilters() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["board-shared-filters"] }),
      client.invalidateQueries({ queryKey: ["board-filter-catalog"] }),
    ]);
}

function FilterEditor({ path, editing, close }: { path: string; editing: Filter | null; close(): void }) {
  const ru = useI18n().locale === "ru";
  const errorText = useErrorText();
  const refresh = useRefreshFilters();
  const vocabulary = useVocabulary();
  const [name, setName] = useState(editing?.name ?? "");
  const [query, setQuery] = useState(editing?.query ?? "");
  const [confirming, setConfirming] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: () =>
      editing
        ? api(`${catalogPath}/${encodeURIComponent(editing.id)}`, {
            method: "PUT",
            body: JSON.stringify({ name, query, version: editing.version }),
          })
        : api(path, { method: "POST", body: JSON.stringify({ name, query }) }),
    onSuccess: async () => {
      await refresh();
      close();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`${catalogPath}/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await refresh();
      close();
    },
  });
  const busy = save.isPending || remove.isPending;
  const attachedElsewhere = remove.error instanceof ApiError && remove.error.code === "conflict";
  return (
    <Dialog
      open
      className="board-view-dialog board-filter-dialog"
      initialFocus={nameInput}
      onClose={() => {
        if (!busy) close();
      }}
      title={
        editing
          ? ru
            ? "Изменить общий фильтр"
            : "Edit shared filter"
          : ru
            ? "Новый общий фильтр"
            : "New shared filter"
      }
    >
      <div className="board-shared-filters__editor">
        <Input
          ref={nameInput}
          label={ru ? "Название общего фильтра" : "Shared filter name"}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={200}
          disabled={busy}
        />
        <QueryEditor value={query} onChange={setQuery} onSubmit={setQuery} vocabulary={vocabulary.data} />
        <Notice
          error={
            attachedElsewhere
              ? ru
                ? "Сначала уберите фильтр с других досок."
                : "Detach this filter from other boards first."
              : save.error || remove.error
                ? errorText(save.error ?? remove.error)
                : null
          }
          onDismiss={() => {
            save.reset();
            remove.reset();
          }}
        />
        {editing && confirming ? (
          <div className="board-view-dialog__actions">
            <span>
              {ru ? "Удалить фильтр с доски и из справочника?" : "Delete this filter from the board and catalog?"}
            </span>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                remove.reset();
                setConfirming(false);
              }}
            >
              {ru ? "Отмена" : "Cancel"}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={remove.isPending}
              disabled={busy}
              onClick={() => remove.mutate(editing.id)}
            >
              {ru ? "Удалить" : "Delete"}
            </Button>
          </div>
        ) : (
          <div className="board-view-dialog__actions">
            {editing && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                className="board-shared-filters__delete"
                onClick={() => {
                  save.reset();
                  setConfirming(true);
                }}
              >
                {ru ? "Удалить из справочника" : "Delete from catalog"}
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              {ru ? "Отмена" : "Cancel"}
            </Button>
            <Button
              type="button"
              disabled={!name.trim() || busy}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              {editing
                ? ru
                  ? "Сохранить изменения"
                  : "Save changes"
                : ru
                  ? "Создать общий фильтр"
                  : "Create shared filter"}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function FilterChoices({
  boardId,
  attached,
  busy,
  onEdit,
  onToggle,
}: {
  boardId: string;
  attached: Filter[];
  busy: boolean;
  onEdit(filter: Filter | null): void;
  onToggle(id: string, attach: boolean): void;
}) {
  const ru = useI18n().locale === "ru";
  const errorText = useErrorText();
  const [search, setSearch] = useState("");
  const catalog = useQuery({
    queryKey: ["board-filter-catalog"],
    queryFn: () => api<{ items: Filter[] }>(catalogPath),
  });
  const attachedIds = new Set(attached.map((filter) => filter.id));
  const options = (catalog.data?.items ?? []).filter((item) => !attachedIds.has(item.id));
  const matches = (item: Filter) => item.name.toLowerCase().includes(search.trim().toLowerCase());
  const pinned = attached.filter(matches);
  const choices = options.filter(matches);
  return (
    <>
      <button type="button" className="button-menu__item" disabled={busy} onClick={() => onEdit(null)}>
        <Plus aria-hidden size={18} />
        {ru ? "Создать фильтр" : "New filter"}
      </button>
      {attached.length + options.length > 5 && (
        <input
          type="search"
          className="ui-input board-filter-search"
          placeholder={ru ? "Найти фильтр" : "Find a filter"}
          aria-label={ru ? "Найти фильтр" : "Find a filter"}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {pinned.length > 0 && (
        <div className="button-menu__group">
          <h3>{ru ? "На доске" : "On this board"}</h3>
          {pinned.map((filter) => {
            const edit = (ru ? "Изменить" : "Edit") + ": " + filter.name;
            const detach = (ru ? "Убрать с доски" : "Detach") + ": " + filter.name;
            return (
              <div key={filter.id} className="board-filter-pinned">
                <span>{filter.name}</span>
                {filter.originBoardId === boardId && (
                  <button
                    type="button"
                    className="ui-icon-button"
                    disabled={busy}
                    aria-label={edit}
                    title={edit}
                    onClick={() => onEdit(filter)}
                  >
                    <PencilSimple aria-hidden size={17} />
                  </button>
                )}
                <button
                  type="button"
                  className="ui-icon-button"
                  disabled={busy}
                  aria-label={detach}
                  title={detach}
                  onClick={() => onToggle(filter.id, false)}
                >
                  <X aria-hidden size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="button-menu__group">
        <h3>{ru ? "Из общего справочника" : "From the shared catalog"}</h3>
        {catalog.isPending ? (
          <p role="status">{ru ? "Загрузка…" : "Loading…"}</p>
        ) : catalog.error ? (
          <Notice error={errorText(catalog.error)} onDismiss={() => void catalog.refetch()} />
        ) : (
          choices.length === 0 && (
            <p>
              {search.trim()
                ? ru
                  ? "Совпадений нет"
                  : "No matches"
                : ru
                  ? "Нет фильтров для добавления"
                  : "No filters to add"}
            </p>
          )
        )}
        {choices.map((item) => {
          const long = item.query.length > 4000;
          const attach = (ru ? "Добавить на доску" : "Attach to board") + ": " + item.name;
          return (
            <button
              type="button"
              className="button-menu__item"
              key={item.id}
              data-filter-id={item.id}
              disabled={busy || long}
              aria-label={attach}
              title={attach}
              onClick={() => onToggle(item.id, true)}
            >
              <span>
                {item.name}
                {item.spaceId && <small>{ru ? "Из поиска" : "From search"}</small>}
                {long && <small>{ru ? "Запрос длиннее 4 000 символов" : "Query exceeds 4,000 characters"}</small>}
              </span>
              <Plus aria-hidden size={17} />
            </button>
          );
        })}
      </div>
    </>
  );
}

export function BoardSharedFilters({
  boardId,
  canEdit,
  onApply,
  currentQuery,
}: {
  boardId: string;
  canEdit: boolean;
  currentQuery: string;
  onApply(query: string): void;
}) {
  const ru = useI18n().locale === "ru";
  const errorText = useErrorText();
  const refresh = useRefreshFilters();
  const path = `/api/v1/boards/${encodeURIComponent(boardId)}/shared-filters`;
  const attached = useQuery({
    queryKey: ["board-shared-filters", boardId],
    queryFn: () => api<{ items: Filter[] }>(path),
    refetchInterval: 15000,
  });
  const [editor, setEditor] = useState<Filter | "new" | null>(null);
  const toggle = useMutation({
    mutationFn: ({ id, attach }: { id: string; attach: boolean }) =>
      api(`${path}/${encodeURIComponent(id)}`, { method: attach ? "POST" : "DELETE" }),
    onSuccess: refresh,
  });
  const filters = attached.data?.items ?? [];
  return (
    <section className="board-shared-filters" aria-label={ru ? "Общие фильтры доски" : "Shared board filters"}>
      {canEdit && (
        <ButtonMenu
          label={ru ? "Общие фильтры" : "Shared filters"}
          title={ru ? "Управление общими фильтрами" : "Manage shared filters"}
          icon={<FunnelSimple aria-hidden size={18} />}
        >
          {(close) => (
            <FilterChoices
              boardId={boardId}
              attached={filters}
              busy={toggle.isPending || !attached.data}
              onEdit={(filter) => {
                close();
                setEditor(filter ?? "new");
              }}
              onToggle={(id, attach) => {
                toggle.mutate({ id, attach });
                close();
              }}
            />
          )}
        </ButtonMenu>
      )}
      {filters.length > 0 && (
        <div className="board-shared-filters__chips">
          {filters.map((filter) => (
            <Button
              type="button"
              key={filter.id}
              variant="secondary"
              aria-pressed={currentQuery === filter.query}
              onClick={() => onApply(currentQuery === filter.query ? "" : filter.query)}
            >
              {filter.name}
            </Button>
          ))}
        </div>
      )}
      {canEdit && editor && (
        <FilterEditor path={path} editing={editor === "new" ? null : editor} close={() => setEditor(null)} />
      )}
      <Notice
        error={toggle.error || attached.error ? errorText(toggle.error ?? attached.error) : null}
        onDismiss={() => toggle.reset()}
      />
    </section>
  );
}
