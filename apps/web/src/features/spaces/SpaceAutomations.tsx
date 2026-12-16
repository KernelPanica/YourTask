import { Link } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { usePeople, useScheme, useTicketTypes } from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";

interface Rule {
  id?: string;
  name: string;
  enabled: boolean;
  event: "ticket_created" | "status_changed";
  conditions: { typeId?: string; statusId?: string; priority?: string; tag?: string };
  action: { kind: "comment"; body: string } | { kind: "assign"; assigneeId: string };
  authorName?: string;
}
const empty: Rule = {
  name: "",
  enabled: true,
  event: "ticket_created",
  conditions: {},
  action: { kind: "comment", body: "" },
};
const path = (spaceId: string) => `/api/v1/spaces/${encodeURIComponent(spaceId)}/automations`;
export function SpaceAutomations({ spaceId }: { spaceId: string }) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const errorText = useErrorText();
  const client = useQueryClient();
  const [editing, setEditing] = useState<Rule | null>(null);
  const rules = useQuery({
    queryKey: ["automations", spaceId],
    queryFn: ({ signal }) => api<{ items: Rule[] }>(path(spaceId), { signal }),
  });
  const save = useMutation({
    mutationFn: (rule: Rule) =>
      api<Rule>(path(spaceId) + (rule.id ? `/${encodeURIComponent(rule.id)}` : ""), {
        method: rule.id ? "PUT" : "POST",
        body: JSON.stringify({
          name: rule.name,
          enabled: rule.enabled,
          event: rule.event,
          conditions: rule.conditions,
          action: rule.action,
        }),
      }),
    onSuccess: async () => {
      setEditing(null);
      await client.invalidateQueries({ queryKey: ["automations", spaceId] });
    },
  });
  return (
    <Card className="space-settings">
      <h2>{ru ? "Автоматизация" : "Automation"}</h2>
      <p>
        {ru
          ? "Когда происходит событие и выполнены все условия, правило выполняет действие с текущими правами автора. Изменение правила передаёт авторство редактору."
          : "When an event matches every condition, the rule acts with its author's current permissions. Editing transfers authorship to the editor."}
      </p>
      {rules.isPending ? <p role="status">{ru ? "Загрузка…" : "Loading…"}</p> : null}
      {rules.isError ? (
        <p role="alert">
          {errorText(rules.error)} <Button onClick={() => void rules.refetch()}>{ru ? "Повторить" : "Retry"}</Button>
        </p>
      ) : null}
      {save.isError ? <p role="alert">{errorText(save.error)}</p> : null}
      {rules.data?.items.length === 0 ? <p>{ru ? "Правил пока нет" : "No rules yet"}</p> : null}
      {rules.data?.items.map((rule) => (
        <div key={rule.id} className="space-settings">
          <strong>{rule.name}</strong>
          <span>
            {rule.enabled ? (ru ? "Включено" : "Enabled") : ru ? "Выключено" : "Disabled"} · {ru ? "Автор" : "Author"}:{" "}
            {rule.authorName}
          </span>
          <div className="button-row">
            <Button
              variant="ghost"
              onClick={() => {
                save.reset();
                setEditing(rule);
              }}
            >
              {ru ? "Изменить" : "Edit"}
            </Button>
            <Button
              variant="ghost"
              disabled={save.isPending}
              onClick={() => save.mutate({ ...rule, enabled: !rule.enabled })}
            >
              {rule.enabled ? (ru ? "Выключить" : "Disable") : ru ? "Включить" : "Enable"}
            </Button>
          </div>
          <RuleRuns spaceId={spaceId} ruleId={rule.id!} ru={ru} />
        </div>
      ))}
      {editing ? (
        <RuleEditor
          key={editing.id ?? "new"}
          spaceId={spaceId}
          initial={editing}
          ru={ru}
          pending={save.isPending}
          onSave={(rule) => save.mutate(rule)}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <Button
          onClick={() => {
            save.reset();
            setEditing(empty);
          }}
        >
          {ru ? "Добавить правило" : "Add rule"}
        </Button>
      )}
    </Card>
  );
}
function RuleRuns({ spaceId, ruleId, ru }: { spaceId: string; ruleId: string; ru: boolean }) {
  const [open, setOpen] = useState(false);
  const errorText = useErrorText();
  const runs = useQuery({
    queryKey: ["automation-runs", spaceId, ruleId],
    enabled: open,
    queryFn: ({ signal }) =>
      api<{
        items: {
          id: string;
          at: number;
          result: string;
          detail: string;
          actorName: string;
          ticketKey: string | null;
        }[];
      }>(`${path(spaceId)}/${ruleId}/runs`, {
        signal,
      }),
  });
  const labels: Record<string, string> = ru
    ? {
        applied: "Выполнено",
        skipped: "Пропущено",
        failed: "Ошибка",
        running: "Выполняется",
        forbidden: "Недостаточно прав",
        validation_failed: "Действие недоступно",
        internal_error: "Ошибка выполнения",
        "Already assigned": "Исполнитель уже назначен",
      }
    : {};
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{ru ? "Журнал выполнений" : "Execution log"}</summary>
      {runs.isError ? <p role="alert">{errorText(runs.error)}</p> : null}
      {open ? (
        <Button variant="ghost" onClick={() => void runs.refetch()}>
          {ru ? "Обновить" : "Refresh"}
        </Button>
      ) : null}
      {runs.data?.items.length === 0 ? <p>{ru ? "Выполнений пока нет" : "No executions yet"}</p> : null}
      <ul>
        {runs.data?.items.map((run) => (
          <li key={run.id}>
            {new Date(run.at).toLocaleString()} · {run.actorName} · {labels[run.result] ?? run.result}
            {run.ticketKey ? (
              <>
                {" "}
                · <Link to={`/tickets/${encodeURIComponent(run.ticketKey)}`}>{run.ticketKey}</Link>
              </>
            ) : null}
            {run.detail ? ` · ${labels[run.detail] ?? run.detail}` : ""}
          </li>
        ))}
      </ul>
    </details>
  );
}
function RuleEditor({
  spaceId,
  initial,
  ru,
  pending,
  onSave,
  onCancel,
}: {
  spaceId: string;
  initial: Rule;
  ru: boolean;
  pending: boolean;
  onSave: (rule: Rule) => void;
  onCancel: () => void;
}) {
  const [rule, setRule] = useState(initial);
  const types = useTicketTypes();
  const people = usePeople();
  const scheme = useScheme(rule.conditions.typeId ?? "", spaceId);
  const condition = (key: keyof Rule["conditions"], value: string) =>
    setRule((current) => {
      const conditions = { ...current.conditions };
      if (value) conditions[key] = value;
      else delete conditions[key];
      if (key === "typeId") delete conditions.statusId;
      return { ...current, conditions };
    });
  const any = ru ? "Любой" : "Any";
  return (
    <form
      className="space-settings"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(rule);
      }}
    >
      <Input
        label={ru ? "Название правила" : "Rule name"}
        required
        maxLength={120}
        value={rule.name}
        onChange={(event) => setRule({ ...rule, name: event.target.value })}
      />
      <Select
        label={ru ? "Когда" : "When"}
        value={rule.event}
        onChange={(event) => setRule({ ...rule, event: event.target.value as Rule["event"] })}
      >
        <option value="ticket_created">{ru ? "Тикет создан" : "Ticket created"}</option>
        <option value="status_changed">{ru ? "Статус изменён" : "Status changed"}</option>
      </Select>
      <fieldset className="space-settings">
        <legend>{ru ? "Если выполнены все условия" : "If all conditions match"}</legend>
        <Select
          label={ru ? "Тип тикета" : "Ticket type"}
          value={rule.conditions.typeId ?? ""}
          onChange={(event) => condition("typeId", event.target.value)}
        >
          <option value="">{any}</option>
          {types.data?.items.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </Select>
        <Select
          label={ru ? "Текущий статус" : "Current status"}
          disabled={!rule.conditions.typeId}
          value={rule.conditions.statusId ?? ""}
          onChange={(event) => condition("statusId", event.target.value)}
        >
          <option value="">{any}</option>
          {scheme.data?.statuses.map((status) => (
            <option key={status.id} value={status.id}>
              {status.name}
            </option>
          ))}
        </Select>
        <Select
          label={ru ? "Приоритет" : "Priority"}
          value={rule.conditions.priority ?? ""}
          onChange={(event) => condition("priority", event.target.value)}
        >
          <option value="">{any}</option>
          {["highest", "high", "normal", "low", "lowest"].map((priority, index) => (
            <option key={priority} value={priority}>
              {ru ? ["Наивысший", "Высокий", "Обычный", "Низкий", "Самый низкий"][index] : priority}
            </option>
          ))}
        </Select>
        <Input
          label={ru ? "Метка (необязательно)" : "Tag (optional)"}
          maxLength={120}
          value={rule.conditions.tag ?? ""}
          onChange={(event) => condition("tag", event.target.value)}
        />
      </fieldset>
      <Select
        label={ru ? "Тогда" : "Then"}
        value={rule.action.kind}
        onChange={(event) =>
          setRule({
            ...rule,
            action:
              event.target.value === "comment" ? { kind: "comment", body: "" } : { kind: "assign", assigneeId: "" },
          })
        }
      >
        <option value="comment">{ru ? "Добавить комментарий" : "Add comment"}</option>
        <option value="assign">{ru ? "Назначить исполнителя" : "Assign person"}</option>
      </Select>
      {rule.action.kind === "comment" ? (
        <label className="ui-field">
          {ru ? "Комментарий" : "Comment"}
          <textarea
            className="ui-input"
            required
            maxLength={50000}
            rows={4}
            value={rule.action.body}
            onChange={(event) => setRule({ ...rule, action: { kind: "comment", body: event.target.value } })}
          />
        </label>
      ) : (
        <Select
          label={ru ? "Исполнитель" : "Assignee"}
          required
          value={rule.action.assigneeId}
          onChange={(event) => setRule({ ...rule, action: { kind: "assign", assigneeId: event.target.value } })}
        >
          <option value="">{ru ? "Выберите человека" : "Choose person"}</option>
          {people.data?.items.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      )}
      <label className="checkbox-inline">
        <input
          type="checkbox"
          checked={rule.enabled}
          onChange={(event) => setRule({ ...rule, enabled: event.target.checked })}
        />
        {ru ? "Правило включено" : "Rule enabled"}
      </label>
      <div className="button-row">
        <Button type="submit" loading={pending}>
          {ru ? "Сохранить" : "Save"}
        </Button>
        <Button disabled={pending} variant="ghost" onClick={onCancel}>
          {ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}
