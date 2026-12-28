import { useState, useEffect } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";

interface Matches {
  items: { id: string; title: string; url: string }[];
  nextCursor: string | null;
  createUrl: string;
}

export function WikiDocumentPicker({
  ticketKey,
  choose,
  busy,
}: {
  ticketKey: string;
  choose: (url: string) => void;
  busy: boolean;
}) {
  const ru = useI18n().locale === "ru";
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [q, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 220);
    return () => clearTimeout(timer);
  }, [input]);
  const query = useInfiniteQuery({
    queryKey: ["wiki-documents", ticketKey, q],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) =>
      api<Matches>(
        "/api/v1/tickets/" +
          encodeURIComponent(ticketKey) +
          "/wiki-documents?" +
          new URLSearchParams({ q, ...(pageParam ? { after: pageParam } : {}) }),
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
      <Button size="sm" type="button" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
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
          {waiting ? (
            <span role="status">{ru ? "Ищем…" : "Searching…"}</span>
          ) : query.isError ? (
            <div role="alert">
              {query.error instanceof ApiError && query.error.status === 409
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
              {items.map((item) => (
                <li key={item.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      choose(item.url);
                      setOpen(false);
                      setInput("");
                    }}
                  >
                    {item.title}
                  </Button>
                </li>
              ))}
            </ul>
          ) : q ? (
            <span role="status">{ru ? "Доступных документов не найдено" : "No accessible documents found"}</span>
          ) : null}
          {query.hasNextPage && (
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
