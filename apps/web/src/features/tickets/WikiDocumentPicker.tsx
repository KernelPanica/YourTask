import { useState, useEffect } from "react";
import type { WikiResource } from "@yourtask/contracts";
import { ArrowLeft, FileText, Folder } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";

interface Matches {
  items: (WikiResource & { id: string; title: string; url: string })[];
  nextCursor: string | null;
  createUrl: string;
}

export function WikiDocumentPicker({
  ticketKey,
  choose,
  busy,
  allowFolder = false,
}: {
  allowFolder?: boolean;
  ticketKey: string;
  choose: (url: string) => void;
  busy: boolean;
}) {
  const ru = useI18n().locale === "ru";
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [q, setQuery] = useState("");
  const [trail, setTrail] = useState<{ id: string; title: string }[]>([]);
  const folder = trail.at(-1);
  function browse(next: typeof trail) {
    setTrail(next);
    setInput("");
    setQuery("");
  }
  function attach(url: string) {
    choose(url);
    setOpen(false);
    browse([]);
  }
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 220);
    return () => clearTimeout(timer);
  }, [input]);
  const query = useInfiniteQuery({
    queryKey: ["wiki-documents", ticketKey, q, q ? "" : folder?.id],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) =>
      api<Matches>(
        "/api/v1/tickets/" +
          encodeURIComponent(ticketKey) +
          "/wiki-documents?" +
          new URLSearchParams({
            q,
            resources: "1",
            ...(!q && folder ? { parent: folder.id } : {}),
            ...(pageParam ? { after: pageParam } : {}),
          }),
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
    enabled: open,
    gcTime: 0,
    refetchOnWindowFocus: "always",
  });
  const waiting = input.trim() !== q || (query.isFetching && !query.isFetchingNextPage);
  const items = waiting || query.isError ? [] : (query.data?.pages.flatMap((page) => page.items) ?? []);
  const createUrl = query.data?.pages[0]?.createUrl;
  return (
    <div className="wiki-document-picker">
      <Button
        size="sm"
        type="button"
        variant="secondary"
        aria-expanded={open}
        onClick={() => {
          browse([]);
          setOpen(!open);
        }}
      >
        {ru ? "Из YourWiki" : "From YourWiki"}
      </Button>
      {open && (
        <div className="wiki-document-browser">
          <label className="ui-field">
            <span className="ui-field__label">{ru ? "Поиск в YourWiki" : "Search YourWiki"}</span>
            <input
              type="search"
              className="ui-input"
              value={input}
              maxLength={200}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </label>
          {folder && !q && (
            <div className="wiki-document-location">
              <Button type="button" size="sm" variant="ghost" onClick={() => browse(trail.slice(0, -1))}>
                <ArrowLeft size={16} aria-hidden />
                {ru ? "Назад" : "Back"}
              </Button>
              {!waiting && !query.isError && items.length > 0 && (
                <span>{items[0]?.path?.join(" / ") || folder.title}</span>
              )}
            </div>
          )}
          {waiting ? (
            <span role="status">{ru ? "Ищем…" : "Searching…"}</span>
          ) : query.isError ? (
            <div role="alert">
              {query.error instanceof ApiError &&
              query.error.problem?.errors?.some((issue) => issue.field === "wiki.mfa")
                ? ru
                  ? "Для поиска в YourWiki подтвердите вход в YourSpace вторым фактором."
                  : "Sign in to YourSpace with a second factor to search YourWiki."
                : query.error instanceof ApiError && query.error.status === 403
                  ? ru
                    ? "Нет прав для добавления ссылок в этот тикет."
                    : "You cannot add links to this ticket."
                  : query.error instanceof ApiError && query.error.status === 409
                    ? ru
                      ? "Войдите снова для поиска в YourWiki."
                      : "Sign in again to search YourWiki."
                    : ru
                      ? "Поиск YourWiki временно недоступен."
                      : "YourWiki search is unavailable."}
              <Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>
                {ru ? "Повторить" : "Retry"}
              </Button>
            </div>
          ) : items.length ? (
            <ul>
              {items.map((item) => {
                const isFolder = item.kind === "folder";
                const Mark = isFolder ? Folder : FileText;
                return (
                  <li key={item.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      aria-label={isFolder ? (ru ? "Открыть папку " : "Open folder ") + item.title : item.title}
                      onClick={() =>
                        isFolder ? browse([...(q ? [] : trail), { id: item.id, title: item.title }]) : attach(item.url)
                      }
                    >
                      <Mark size={18} aria-hidden />
                      <span className="wiki-document-result">
                        {item.title}
                        {q && <small>{[ru ? "Файлы" : "Files", ...(item.path ?? [])].join(" / ")}</small>}
                      </span>
                    </Button>
                    {isFolder && allowFolder && (
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        disabled={busy}
                        aria-label={(ru ? "Прикрепить папку " : "Attach folder ") + item.title}
                        onClick={() => attach(item.url)}
                      >
                        {ru ? "Прикрепить" : "Attach"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : q ? (
            <span role="status">{ru ? "Доступных документов не найдено" : "No accessible documents found"}</span>
          ) : (
            <span role="status">{ru ? "Нет доступных файлов или папок" : "No accessible files or folders"}</span>
          )}
          {!waiting && !query.isError && query.hasNextPage && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              loading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {ru ? "Показать ещё" : "Show more"}
            </Button>
          )}
          {createUrl && (
            <a href={createUrl} target="_blank" rel="noopener noreferrer">
              {ru ? "Создать документ в YourWiki ↗" : "Create a document in YourWiki ↗"}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
