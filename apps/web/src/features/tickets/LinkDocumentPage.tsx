import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner } from "@yourworkspace/ui";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../../api/client";
import { linkKeys, ticketKeys, useTicketTypes } from "../../api/hooks";
import { StudioIcon } from "../../components/StudioIcon";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { TypeMark } from "../setup/shared";
import "./link-document.css";

interface Target {
  key: string;
  title: string;
  typeId: string;
  linked: boolean;
}
interface Targets {
  document: { id: string; title: string; url: string };
  items: Target[];
}
const endpoint = "/api/v1/wiki-link-targets";
const limit = 20;

function message(error: unknown, ru: boolean, saving: boolean) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 409 || status === 401)
    return ru
      ? "Войдите в YourTask через YourSpace ещё раз, чтобы открыть документ."
      : "Sign in to YourTask through YourSpace again to open this document.";
  if (status === 502 || status === 503)
    return ru
      ? "YourWiki временно недоступна или подключение не подтверждено. Повторите попытку. Если ошибка сохраняется, обратитесь к администратору."
      : "YourWiki is temporarily unavailable or its connection could not be verified. Try again. If the error persists, contact an administrator.";
  if (saving && (status === 403 || status === 404))
    return ru
      ? "Доступ к документу или одной из карточек изменился. Обновите список."
      : "Access to the document or a ticket changed. Refresh the list.";
  if (status === 404 || status === 403)
    return ru
      ? "Документ недоступен. Проверьте права в YourWiki."
      : "Document unavailable. Check your access in YourWiki.";
  if (status === 400)
    return ru
      ? "Откройте документ в подключённой YourWiki и выберите «Связать с задачей»."
      : "Open a document in the connected YourWiki and select Link to task.";
  if (saving)
    return ru
      ? "Не удалось подтвердить сохранение. Проверьте список связанных задач."
      : "Could not confirm the changes. Check the linked tasks.";
  return ru ? "Не удалось загрузить список задач." : "Could not load tasks.";
}

/** Wiki opens this screen with only a document address. All titles and access decisions come from Task. */
export default function LinkDocumentPage() {
  const [params] = useSearchParams();
  const url = params.get("url") ?? "";
  return params.get("view") === "linked" ? <LinkedTickets key={url} url={url} /> : <TargetPicker key={url} url={url} />;
}

interface LinkedResult {
  document: Targets["document"];
  items: { key: string; title: string; space: string }[];
  canLink: boolean;
}

/** The document opens a read view. Editing a link remains an explicit, separate action. */
function LinkedTickets({ url }: { url: string }) {
  const ru = useI18n().locale === "ru";
  const linked = useQuery({
    queryKey: ["wiki-link-targets", url, "linked", "read"],
    queryFn: ({ signal }) =>
      api<LinkedResult>(endpoint + "?" + new URLSearchParams({ url, view: "linked" }), { signal }),
    enabled: !!url,
    gcTime: 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const result = linked.isError || linked.isFetching ? undefined : linked.data;
  return (
    <section className="wiki-picker" aria-labelledby="wiki-linked-title">
      <header>
        <h1 id="wiki-linked-title">{ru ? "Связанные тикеты" : "Linked tickets"}</h1>
        {result && (
          <a className="wiki-picker-source" href={result.document.url} rel="noreferrer">
            <StudioIcon name="FileText" size={18} />
            <span>{result.document.title}</span>
          </a>
        )}
      </header>
      {!url || linked.isError ? (
        <div className="wiki-picker-problem">
          <Banner tone="error" title={message(linked.error ?? new ApiError(400, "validation_failed"), ru, false)} />
          {url && (
            <Button variant="secondary" onClick={() => void linked.refetch()}>
              {ru ? "Повторить" : "Retry"}
            </Button>
          )}
        </div>
      ) : !result ? (
        <p className="wiki-picker-problem" role="status">
          {ru ? "Проверяем доступ…" : "Checking access…"}
        </p>
      ) : (
        <div className="wiki-picker-list">
          {result.items.length === 0 && (
            <p>{ru ? "Нет доступных связанных тикетов." : "No linked tickets available."}</p>
          )}
          {result.items.map((item) => (
            <div key={item.key} className="wiki-linked-ticket">
              <Link to={"/tickets/" + encodeURIComponent(item.key)}>
                <strong>{item.key}</strong> {item.title}
              </Link>
              <Link
                to={"/spaces/" + encodeURIComponent(item.space) + "/tree?root=" + encodeURIComponent(item.key)}
                aria-label={(ru ? "Ветка в дереве " : "View branch ") + item.key}
              >
                {ru ? "Ветка в дереве" : "View branch"}
              </Link>
            </div>
          ))}
        </div>
      )}
      {result && (
        <footer>
          <a className="wiki-picker-back" href={result.document.url} rel="noreferrer">
            {ru ? "К документу" : "Back to document"}
          </a>
          {result.canLink && (
            <Link className="ui-button ui-button--secondary" to={"?" + new URLSearchParams({ url })}>
              {ru ? "Связать с задачей" : "Link to task"}
            </Link>
          )}
        </footer>
      )}
    </section>
  );
}

function TargetPicker({ url }: { url: string }) {
  const ru = useI18n().locale === "ru";
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [selected, setSelected] = useState<Target[]>([]);
  const types = useTicketTypes();
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [search]);
  const query = useQuery({
    queryKey: ["wiki-link-targets", url, q],
    queryFn: ({ signal }) => api<Targets>(endpoint + "?" + new URLSearchParams({ url, q }), { signal }),
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
    enabled: !!url,
  });
  const save = useMutation({
    mutationFn: (keys: string[]) =>
      api<{ keys: string[] }>(endpoint, { method: "POST", body: JSON.stringify({ url, keys }) }),
    retry: false,
    onSuccess: ({ keys }) => {
      for (const key of keys) {
        void client.invalidateQueries({ queryKey: linkKeys.web(key) });
        void client.invalidateQueries({ queryKey: ticketKeys.history(key) });
      }
    },
  });
  const toggle = (item: Target, checked: boolean) => {
    if (save.isPending || item.linked) return;
    if (!checked && selected.length === 1) setSelectedOnly(false);
    setSelected(checked ? [...selected, item] : selected.filter((t) => t.key !== item.key));
  };
  const waiting = query.isPending || query.isPlaceholderData || q !== search.trim();
  const items = selectedOnly ? selected : (query.data?.items ?? []);
  const failure = query.error ?? save.error;
  const docView = query.data?.document;
  const done = save.isSuccess;
  const searchLabel = ru ? "Номер или название задачи" : "Task number or title";
  const unavailable = !!failure || !url;
  const back =
    docView && !query.error ? (
      <a className="wiki-picker-back" href={docView.url} rel="noreferrer">
        {ru ? "К документу" : "Back to document"}
      </a>
    ) : (
      <Link className="wiki-picker-back" to="/" replace>
        {ru ? "К пространствам" : "All spaces"}
      </Link>
    );
  return (
    <section className="wiki-picker" aria-labelledby="wiki-picker-title">
      <header>
        <h1 id="wiki-picker-title">
          {done
            ? ru
              ? save.data.keys.length === 1
                ? "Документ связан с задачей"
                : "Документ связан с задачами"
              : "Document linked"
            : ru
              ? "Связать с задачей"
              : "Link to task"}
        </h1>
        {docView && !query.error && (
          <div className="wiki-picker-source">
            <StudioIcon name="FileText" size={18} />
            <span>{docView.title}</span>
          </div>
        )}
      </header>
      {done ? (
        <div role="status" className="wiki-picker-done">
          {selected
            .filter((t) => save.data.keys.includes(t.key))
            .map((t) => (
              <Link
                className="wiki-picker-row"
                key={t.key}
                to={"/tickets/" + encodeURIComponent(t.key)}
                state={{ fromWikiLink: true }}
                replace
              >
                <StudioIcon name="CheckCircle" size={19} />
                <span>
                  <strong>{t.key}</strong> {t.title}
                </span>
                <StudioIcon name="ArrowRight" size={18} />
              </Link>
            ))}
        </div>
      ) : (
        <>
          {!!url && (
            <div className="wiki-picker-search">
              <StudioIcon name="MagnifyingGlass" size={18} />
              <input
                type="search"
                aria-label={searchLabel}
                placeholder={searchLabel}
                maxLength={100}
                value={selectedOnly ? "" : search}
                disabled={save.isPending}
                onChange={(e) => {
                  setSearch(e.currentTarget.value);
                  setSelectedOnly(false);
                }}
              />
            </div>
          )}
          {unavailable ? (
            <div className="wiki-picker-problem">
              <Banner
                tone="error"
                title={message(failure ?? new ApiError(400, "validation_failed"), ru, save.isError)}
              />
              {!!url && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    save.reset();
                    setSelected([]);
                    setSelectedOnly(false);
                    void query.refetch();
                  }}
                >
                  {ru ? "Обновить список" : "Refresh list"}
                </Button>
              )}
            </div>
          ) : (
            <>
              <div
                key={q + String(selectedOnly)}
                className="wiki-picker-list"
                role="group"
                aria-label={ru ? "Задачи" : "Tasks"}
                aria-busy={waiting && !selectedOnly}
              >
                {waiting && !selectedOnly ? (
                  <p role="status">{ru ? "Ищем задачи…" : "Searching…"}</p>
                ) : items.length === 0 ? (
                  <p role="status">
                    {q
                      ? ru
                        ? "Ничего не найдено. Измените запрос."
                        : "No matches. Try a different search."
                      : ru
                        ? "Нет задач, которые вы можете редактировать."
                        : "You have no editable tasks."}
                  </p>
                ) : (
                  items.map((item) => {
                    const type = types.data?.items.find((t) => t.id === item.typeId);
                    const checked = item.linked || selected.some((t) => t.key === item.key);
                    return (
                      <label key={item.key} className="wiki-picker-row" data-linked={item.linked}>
                        {type ? (
                          <TypeMark size={14} icon={type.icon} color={type.color} iconColor={type.iconColor} />
                        ) : (
                          <StudioIcon name="CheckSquare" size={18} />
                        )}
                        <span>
                          <strong>{item.key}</strong> {item.title}
                          {item.linked && <small> {ru ? "Уже связана" : "Already linked"}</small>}
                        </span>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={item.linked || (!checked && selected.length >= limit) || save.isPending}
                          onChange={(e) => toggle(item, e.currentTarget.checked)}
                        />
                      </label>
                    );
                  })
                )}
              </div>
              {selected.length > 0 && (
                <button
                  type="button"
                  className="wiki-picker-selected"
                  aria-pressed={selectedOnly}
                  onClick={() => setSelectedOnly(!selectedOnly)}
                >
                  {selectedOnly
                    ? ru
                      ? "К результатам поиска"
                      : "Back to results"
                    : (ru ? "Выбрано" : "Selected") + " · " + selected.length + " / " + limit}
                </button>
              )}
            </>
          )}
        </>
      )}
      <footer>
        {!save.isPending && back}
        {!done && !unavailable && (
          <Button
            disabled={waiting || selected.length === 0 || save.isPending}
            loading={save.isPending}
            onClick={() => save.mutate(selected.map((t) => t.key))}
          >
            {ru ? "Сохранить" : "Save"}
          </Button>
        )}
      </footer>
    </section>
  );
}
