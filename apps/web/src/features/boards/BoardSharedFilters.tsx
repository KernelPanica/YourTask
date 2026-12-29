import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVocabulary } from "../../api/hooks";
import { api } from "../../api/client";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { QueryEditor } from "../search/QueryEditor";
import { Notice, useErrorText } from "../directory/shared";

type Filter = { id: string; name: string; query: string; originBoardId: string; version: number };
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
  const { locale } = useI18n();
  const ru = locale === "ru",
    errorText = useErrorText();
  const client = useQueryClient();
  const vocabulary = useVocabulary();
  const path = `/api/v1/boards/${encodeURIComponent(boardId)}/shared-filters`;
  const attached = useQuery({
    queryKey: ["board-shared-filters", boardId],
    queryFn: () => api<{ items: Filter[] }>(path),
    refetchInterval: 15000,
  });
  const catalog = useQuery({
    queryKey: ["board-filter-catalog"],
    queryFn: () => api<{ items: Filter[] }>("/api/v1/board-filter-catalog"),
    enabled: canEdit,
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [picked, setPicked] = useState("");
  const [editing, setEditing] = useState<Filter | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["board-shared-filters"] });
    await client.invalidateQueries({ queryKey: ["board-filter-catalog"] });
  };
  const save = useMutation({
    mutationFn: () =>
      editing
        ? api(`/api/v1/board-filter-catalog/${encodeURIComponent(editing.id)}`, {
            method: "PUT",
            body: JSON.stringify({ name, query, version: editing.version }),
          })
        : api(path, { method: "POST", body: JSON.stringify({ name, query }) }),
    onSuccess: async () => {
      setEditing(null);
      setEditorOpen(false);
      setName("");
      setQuery("");
      await refresh();
    },
  });
  const attach = useMutation({
    mutationFn: () => api(`${path}/${encodeURIComponent(picked)}`, { method: "POST" }),
    onSuccess: async () => {
      setPicked("");
      await refresh();
    },
  });
  const detach = useMutation({
    mutationFn: (id: string) => api(`${path}/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/v1/board-filter-catalog/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  return (
    <section className="board-shared-filters" aria-label={ru ? "Общие фильтры доски" : "Shared board filters"}>
      <div className="board-shared-filters__chips">
        {attached.data?.items.map((filter) => (
          <span className="board-shared-filters__chip" key={filter.id}>
            <Button
              type="button"
              variant="secondary"
              aria-pressed={currentQuery === filter.query}
              onClick={() => onApply(currentQuery === filter.query ? "" : filter.query)}
            >
              {filter.name}
            </Button>
            {canEdit && filter.originBoardId === boardId && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditorOpen(true);
                  setEditing(filter);
                  setName(filter.name);
                  setQuery(filter.query);
                }}
              >
                {ru ? "Изменить" : "Edit"}
              </Button>
            )}
            {canEdit && (
              <Button
                type="button"
                variant="ghost"
                disabled={detach.isPending}
                onClick={() => detach.mutate(filter.id)}
                aria-label={`${ru ? "Убрать с доски" : "Detach"}: ${filter.name}`}
              >
                {ru ? "Убрать" : "Detach"}
              </Button>
            )}
          </span>
        ))}
      </div>
      {canEdit && (
        <details open={editorOpen} onToggle={(event) => setEditorOpen(event.currentTarget.open)}>
          <summary>{ru ? "Управление общими фильтрами" : "Manage shared filters"}</summary>
          <div className="board-shared-filters__editor">
            <div className="board-shared-filters__catalog">
              <Select
                label={ru ? "Из общего справочника" : "From the shared catalog"}
                value={picked}
                onChange={(event) => setPicked(event.target.value)}
              >
                <option value="">{ru ? "Выберите фильтр" : "Choose a filter"}</option>
                {catalog.data?.items
                  .filter((item) => !attached.data?.items.some((filter) => filter.id === item.id))
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </Select>
              <Button
                type="button"
                variant="secondary"
                disabled={!picked || attach.isPending}
                onClick={() => attach.mutate()}
              >
                {ru ? "Добавить на доску" : "Attach to board"}
              </Button>
            </div>
            <Input
              label={ru ? "Название общего фильтра" : "Shared filter name"}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
            />
            <QueryEditor value={query} onChange={setQuery} onSubmit={setQuery} vocabulary={vocabulary.data} />
            <div className="board-shared-filters__actions">
              <Button type="button" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
                {editing
                  ? ru
                    ? "Сохранить изменения"
                    : "Save changes"
                  : ru
                    ? "Создать общий фильтр"
                    : "Create shared filter"}
              </Button>
              {editing && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setEditing(null);
                    setName("");
                    setQuery("");
                  }}
                >
                  {ru ? "Отмена" : "Cancel"}
                </Button>
              )}
              {editing && (
                <Button
                  type="button"
                  variant="ghost"
                  className="board-shared-filters__delete"
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate(editing.id, {
                      onSuccess: () => {
                        setEditing(null);
                        setName("");
                        setQuery("");
                      },
                    })
                  }
                >
                  {ru ? "Удалить из справочника" : "Delete from catalog"}
                </Button>
              )}
            </div>
          </div>
        </details>
      )}
      <Notice
        error={
          remove.error || save.error || attach.error || detach.error || attached.error || catalog.error
            ? errorText(remove.error ?? save.error ?? attach.error ?? detach.error ?? attached.error ?? catalog.error)
            : null
        }
        onDismiss={() => {
          remove.reset();
          save.reset();
          attach.reset();
          detach.reset();
        }}
      />
    </section>
  );
}
