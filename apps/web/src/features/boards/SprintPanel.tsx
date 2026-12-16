import { useEffect, useState } from "react";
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
  const [selected, setSelected] = useState("");
  const data = useQuery({
    queryKey: ["sprints", boardId, selected],
    placeholderData: (previous, query) => (query?.queryKey[1] === boardId ? previous : undefined),
    queryFn: () =>
      api<{ items: Sprint[]; canManage: boolean }>(base + "?include=" + encodeURIComponent(selected || "none")),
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
  const ids = sprint?.tickets.map((t) => t.id).join(",") ?? "";
  useEffect(() => {
    onFilterChange(selected ? (sprint?.tickets.map((t) => t.id) ?? []) : null);
  }, [selected, ids, Boolean(sprint)]);
  useEffect(() => {
    setSelected("");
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
  if (data.isPending) return null;
  if (data.isError)
    return (
      <p role="alert">
        {text("Could not load sprints", "Не удалось загрузить спринты")}{" "}
        <button type="button" onClick={() => void data.refetch()}>
          {text("Retry", "Повторить")}
        </button>
      </p>
    );
  return (
    <section aria-label={text("Sprints", "Спринты")} className="board-sprints">
      <label>
        {text("Sprint", "Спринт")}{" "}
        <select
          value={selected}
          onChange={(e) => {
            setSelected(e.target.value);
            setEditing(false);
            setClosing(false);
          }}
        >
          <option value="">{text("All board tasks", "Все задачи доски")}</option>
          {data.data?.items.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {text(s.state, { planned: "Запланирован", active: "Активен", closed: "Закрыт" }[s.state])}
            </option>
          ))}
        </select>
      </label>
      {data.data?.canManage ? (
        <button
          type="button"
          onClick={() => {
            setSelected("");
            edit();
          }}
        >
          {text("Create sprint", "Создать спринт")}
        </button>
      ) : null}
      {mutate.isError ? <p role="alert">{mutate.error.message}</p> : null}
      {editing ? (
        <form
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
          <label>
            {text("Name", "Название")}{" "}
            <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {text("Goal", "Цель")} <textarea maxLength={4000} value={goal} onChange={(e) => setGoal(e.target.value)} />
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
          <button disabled={mutate.isPending || !name.trim()} type="submit">
            {text("Save", "Сохранить")}
          </button>
          <button type="button" onClick={() => setEditing(false)}>
            {text("Cancel", "Отмена")}
          </button>
        </form>
      ) : null}
      {data.isPlaceholderData ? (
        <span role="status">{text("Loading…", "Загрузка…")}</span>
      ) : sprint ? (
        <div>
          <p>
            <strong>{sprint.name}</strong> {sprint.startDate} — {sprint.endDate}
          </p>
          {sprint.goal ? <p>{sprint.goal}</p> : null}
          {data.data?.canManage && sprint.state !== "closed" ? (
            <div>
              <button type="button" onClick={() => edit(sprint)}>
                {text("Edit sprint", "Изменить спринт")}
              </button>
              {sprint.state === "planned" ? (
                <button
                  disabled={mutate.isPending}
                  type="button"
                  onClick={() => perform(`/${sprint.id}/start`, "POST")}
                >
                  {text("Start sprint", "Начать спринт")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setClosing(true);
                    setCarry([]);
                    setTarget("");
                  }}
                >
                  {text("Close sprint", "Закрыть спринт")}
                </button>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  perform(`/${sprint.id}/tickets/${encodeURIComponent(ticketKey.trim())}`, "PUT");
                }}
              >
                <label>
                  {text("Task key from this board", "Ключ задачи с этой доски")}{" "}
                  <input value={ticketKey} onChange={(e) => setTicketKey(e.target.value)} placeholder="YT-123" />
                </label>
                <button type="submit" disabled={mutate.isPending || !ticketKey.trim()}>
                  {text("Add task", "Добавить задачу")}
                </button>
              </form>
            </div>
          ) : null}
          {closing ? (
            <form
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
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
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
                  <label key={t.id}>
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
              <button type="submit" disabled={mutate.isPending || (carry.length > 0 && !target)}>
                {text("Confirm close", "Подтвердить закрытие")}
              </button>
              <button type="button" onClick={() => setClosing(false)}>
                {text("Cancel", "Отмена")}
              </button>
            </form>
          ) : null}
          {sprint.state === "closed" ? <p>{text("Closing snapshot", "Итоги на момент закрытия")}</p> : null}
          <ul>
            {sprint.tickets.map((t) => (
              <li key={t.id}>
                <a href={`/tickets/${t.key}`}>{t.key}</a> {t.title} · {t.statusName}
                {data.data?.canManage && sprint.state !== "closed" ? (
                  <button
                    type="button"
                    disabled={mutate.isPending}
                    onClick={() => perform(`/${sprint.id}/tickets/${t.key}`, "DELETE")}
                  >
                    {text("Remove", "Убрать")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
