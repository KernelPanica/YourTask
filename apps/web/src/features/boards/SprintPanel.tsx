import { useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { Button } from "@yourworkspace/ui";
import "./sprints.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client.js";
import { useI18n } from "../../i18n/index.js";

interface SprintTicket {
  id: string;
  key: string;
  title: string;
  statusName: string;
  category: string;
}
interface Sprint {
  id: string;
  name: string;
  goal: string;
  startDate: string | null;
  endDate: string | null;
  state: "planned" | "active" | "closed";
  tickets: SprintTicket[];
}
export function SprintPanel({
  boardId,
  onFilterChange,
  onChanged,
}: {
  boardId: string;
  onFilterChange(ids: string[] | null): void;
  onChanged?(): void;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const text = (en: string, russian: string) => (ru ? russian : en);
  const cache = useQueryClient();
  const base = `/api/v1/boards/${encodeURIComponent(boardId)}/sprints`;
  const [params, setParams] = useSearchParams();
  const selected = params.get("sprint") ?? "";
  const setSelected = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set("sprint", value);
    else next.delete("sprint");
    setParams(next, { replace: true });
  };
  const data = useQuery({
    queryKey: ["sprints", boardId, selected],
    placeholderData: (previous, query) => (query?.queryKey[1] === boardId ? previous : undefined),
    queryFn: () =>
      api<{
        items: Sprint[];
        backlogTickets?: SprintTicket[];
        canManage: boolean;
        settings?: { enabled: boolean; version: number };
      }>(base + "?include=" + encodeURIComponent(selected || "none")),
  });
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [ticketKey, setTicketKey] = useState("");
  const [closing, setClosing] = useState(false);
  const [target, setTarget] = useState("");
  const [carry, setCarry] = useState<string[]>([]);
  const sprint = data.data?.items.find((s) => s.id === selected);
  const visibleTickets = selected === "backlog" ? (data.data?.backlogTickets ?? []) : (sprint?.tickets ?? []);
  const ids = visibleTickets.map((ticket) => ticket.id).join(",");
  useEffect(() => {
    onFilterChange(selected ? visibleTickets.map((ticket) => ticket.id) : null);
  }, [selected, ids, Boolean(sprint)]);
  useEffect(() => {
    setEditing(false);
    setClosing(false);
  }, [boardId]);
  const mutate = useMutation({
    mutationFn: ({ path = "", method, body }: { path?: string; method: string; body?: unknown }) =>
      api<Sprint>(`${base}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["sprints", boardId] });
      onChanged?.();
      setEditing(false);
      setClosing(false);
      setTicketKey("");
    },
  });
  const perform = (path: string, method: string, body?: unknown) => mutate.mutate({ path, method, body });
  function edit(value?: Sprint) {
    setName(value?.name ?? "");
    setGoal(value?.goal ?? "");
    setStartDate(value?.startDate ?? "");
    setEndDate(value?.endDate ?? "");
    setEditing(true);
  }
  const settings = useMutation({
    mutationFn: (enabled: boolean) =>
      api(`${base}/settings`, {
        method: "PUT",
        body: JSON.stringify({ enabled, version: data.data?.settings?.version ?? 0 }),
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["sprints", boardId] }),
  });
  if (data.isPending) return null;
  if (data.isError)
    return (
      <p role="alert">
        {text("Could not load sprints", "Не удалось загрузить спринты")}{" "}
        <Button variant="secondary" type="button" onClick={() => void data.refetch()}>
          {text("Retry", "Повторить")}
        </Button>
      </p>
    );
  return (
    <section aria-label={text("Sprints", "Спринты")} className="board-sprints">
      {data.data?.canManage && data.data.settings && (
        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={
              settings.isPending ? (settings.variables ?? data.data.settings.enabled) : data.data.settings.enabled
            }
            disabled={settings.isPending}
            onChange={(event) => settings.mutate(event.target.checked)}
          />
          {text("Enable sprint planning on this board", "Включить спринты на этой доске")}
        </label>
      )}
      {settings.isError && <p role="alert">{settings.error.message}</p>}
      {data.data?.settings?.enabled === false ? (
        <p>
          {text(
            "Sprint planning is optional. Enable it to create a sprint; Kanban remains available.",
            "Спринты необязательны. Включите их для создания спринта; канбан доступен и без них.",
          )}
        </p>
      ) : (
        <>
          <div className="board-sprints__toolbar">
            <label className="board-sprints__selector">
              {text("Sprint", "Спринт")}{" "}
              <select
                aria-label={text("Sprint", "Спринт")}
                value={selected}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setEditing(false);
                  setClosing(false);
                }}
              >
                <option value="">{text("All board tasks", "Все задачи доски")}</option>
                <option value="backlog">{text("Backlog", "Бэклог")}</option>
                {data.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ·{" "}
                    {text(s.state, { planned: "Запланирован", active: "Активен", closed: "Закрыт" }[s.state])}
                  </option>
                ))}
              </select>
            </label>
            {data.data?.canManage ? (
              <Button
                variant="secondary"
                type="button"
                onClick={() => {
                  setSelected("");
                  edit();
                }}
              >
                {text("Create sprint", "Создать спринт")}
              </Button>
            ) : null}
          </div>
          {mutate.isError ? <p role="alert">{mutate.error.message}</p> : null}
          {editing ? (
            <form
              className="board-sprints__editor"
              onSubmit={(e) => {
                e.preventDefault();
                perform(sprint ? `/${sprint.id}` : "", sprint ? "PATCH" : "POST", {
                  name,
                  goal,
                  startDate: startDate || null,
                  endDate: endDate || null,
                });
              }}
            >
              <label className="board-sprints__name">
                {text("Name", "Название")}{" "}
                <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                {text("Start date", "Дата начала")}{" "}
                <input
                  type="date"
                  value={startDate}
                  max={endDate || undefined}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </label>
              <label>
                {text("End date", "Дата окончания")}{" "}
                <input
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </label>
              <label className="board-sprints__goal">
                {text("Goal", "Цель")}{" "}
                <textarea maxLength={4000} value={goal} onChange={(e) => setGoal(e.target.value)} />
              </label>
              <div className="board-sprints__form-actions">
                <Button variant="primary" disabled={mutate.isPending || !name.trim()} type="submit">
                  {text("Save", "Сохранить")}
                </Button>
                <Button variant="ghost" type="button" onClick={() => setEditing(false)}>
                  {text("Cancel", "Отмена")}
                </Button>
              </div>
            </form>
          ) : null}
          {selected === "backlog" && !data.isPlaceholderData && (
            <p role="status">
              {text("Backlog", "Бэклог")}: {visibleTickets.length}
            </p>
          )}
          {data.isPlaceholderData ? (
            <span role="status">{text("Loading…", "Загрузка…")}</span>
          ) : sprint ? (
            <div className="board-sprints__detail">
              <div className="board-sprints__summary">
                <strong>{sprint.name}</strong>
                {sprint.startDate || sprint.endDate ? (
                  <span>
                    {sprint.startDate} {sprint.startDate && sprint.endDate ? "—" : ""} {sprint.endDate}
                  </span>
                ) : null}
              </div>
              {sprint.goal ? <p className="board-sprints__goal-text">{sprint.goal}</p> : null}
              {data.data?.canManage && sprint.state !== "closed" ? (
                <div className="board-sprints__manage">
                  <div className="board-sprints__actions">
                    <Button variant="secondary" type="button" onClick={() => edit(sprint)}>
                      {text("Edit sprint", "Изменить спринт")}
                    </Button>
                    {sprint.state === "planned" ? (
                      <Button
                        variant="secondary"
                        disabled={mutate.isPending}
                        type="button"
                        onClick={() => perform(`/${sprint.id}/start`, "POST")}
                      >
                        {text("Start sprint", "Начать спринт")}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        type="button"
                        onClick={() => {
                          setClosing(true);
                          setCarry([]);
                          setTarget("");
                        }}
                      >
                        {text("Close sprint", "Закрыть спринт")}
                      </Button>
                    )}
                  </div>
                  <form
                    className="board-sprints__add-task"
                    onSubmit={(e) => {
                      e.preventDefault();
                      perform(`/${sprint.id}/tickets/${encodeURIComponent(ticketKey.trim())}`, "PUT");
                    }}
                  >
                    <label>
                      {text("Task key from this board", "Ключ задачи с этой доски")}{" "}
                      <input value={ticketKey} onChange={(e) => setTicketKey(e.target.value)} placeholder="YT-123" />
                    </label>
                    <Button variant="secondary" type="submit" disabled={mutate.isPending || !ticketKey.trim()}>
                      {text("Add task", "Добавить задачу")}
                    </Button>
                  </form>
                </div>
              ) : null}
              {closing ? (
                <form
                  className="board-sprints__close"
                  onSubmit={(e) => {
                    e.preventDefault();
                    perform(`/${sprint.id}/close`, "POST", {
                      ...(target ? { targetSprintId: target } : {}),
                      carryTicketKeys: carry,
                    });
                  }}
                >
                  <p>
                    {text(
                      "Select unfinished tasks to carry forward. The closing snapshot is preserved.",
                      "Выберите незавершённые задачи для переноса. Итоги спринта сохранятся.",
                    )}
                  </p>
                  <label>
                    {text("Next sprint", "Следующий спринт")}{" "}
                    <select
                      aria-label={text("Next sprint", "Следующий спринт")}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                    >
                      <option value="">{text("Return to backlog", "Вернуть в бэклог")}</option>
                      {data.data?.items
                        .filter((s) => s.state === "planned" && s.id !== sprint.id)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  {sprint.tickets
                    .filter((t) => t.category !== "done")
                    .map((t) => (
                      <label className="board-sprints__carry" key={t.id}>
                        <input
                          type="checkbox"
                          checked={carry.includes(t.key)}
                          onChange={(e) =>
                            setCarry((old) => (e.target.checked ? [...old, t.key] : old.filter((k) => k !== t.key)))
                          }
                        />{" "}
                        {t.key} {t.title}
                      </label>
                    ))}
                  <div className="board-sprints__form-actions">
                    <Button variant="primary" type="submit" disabled={mutate.isPending}>
                      {text("Confirm close", "Подтвердить закрытие")}
                    </Button>
                    <Button variant="ghost" type="button" onClick={() => setClosing(false)}>
                      {text("Cancel", "Отмена")}
                    </Button>
                  </div>
                </form>
              ) : null}
              {sprint.state === "closed" ? <p>{text("Closing snapshot", "Итоги на момент закрытия")}</p> : null}
              <ul className="board-sprints__tickets">
                {sprint.tickets.map((t) => (
                  <li key={t.id}>
                    <span className="board-sprints__ticket-title">
                      <a href={`/tickets/${t.key}`}>{t.key}</a> {t.title}
                    </span>
                    <span className="board-sprints__ticket-status">{t.statusName}</span>
                    {data.data?.canManage && sprint.state !== "closed" ? (
                      <Button
                        variant="secondary"
                        type="button"
                        disabled={mutate.isPending}
                        onClick={() => perform(`/${sprint.id}/tickets/${t.key}`, "DELETE")}
                      >
                        {text("Remove", "Убрать")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
