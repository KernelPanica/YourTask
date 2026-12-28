import { ScheduledAutomations } from "./ScheduledAutomations";
import { Link } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { RuleEditor, type Rule } from "./RuleEditor";
import { Button, Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";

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
          additionalActions: rule.additionalActions,
        }),
      }),
    onSuccess: async () => {
      setEditing(null);
      await client.invalidateQueries({ queryKey: ["automations", spaceId] });
    },
  });
  return (
    <>
      <ScheduledAutomations spaceId={spaceId} />
      <Card className="space-settings automation-list">
        <h2>{ru ? "Автоматизация" : "Automation"}</h2>
        <p>
          {ru
            ? "Правила работают с текущими правами автора. После изменения правила вы становитесь его автором."
            : "Rules run with the author’s current permissions. Editing makes you the author."}
        </p>
        {rules.isPending ? <p role="status">{ru ? "Загрузка…" : "Loading…"}</p> : null}
        {rules.isError ? (
          <p role="alert">
            {errorText(rules.error)} <Button onClick={() => void rules.refetch()}>{ru ? "Повторить" : "Retry"}</Button>
          </p>
        ) : null}
        {!editing && save.isError ? <p role="alert">{errorText(save.error)}</p> : null}
        {rules.data?.items.length === 0 ? <p>{ru ? "Правил пока нет" : "No rules yet"}</p> : null}
        {rules.data?.items.map((rule) => (
          <div key={rule.id} className="automation-row">
            <strong>{rule.name}</strong>
            <small>
              {rule.event === "ticket_created"
                ? ru
                  ? "Создание карточки"
                  : "Issue created"
                : ru
                  ? "Смена статуса"
                  : "Status changed"}{" "}
              · {ru ? "Действий" : "Actions"} {1 + (rule.additionalActions?.length ?? 0)}
            </small>
            <span>
              {rule.enabled ? (ru ? "Включено" : "Enabled") : ru ? "Выключено" : "Disabled"} · {ru ? "Автор" : "Author"}
              : {rule.authorName}
            </span>
            <div className="button-row">
              <Button
                disabled={save.isPending}
                variant="ghost"
                onClick={() => {
                  save.reset();
                  const { id: _id, ...copy } = rule;
                  setEditing({
                    ...copy,
                    name: ((ru ? "Копия · " : "Copy · ") + rule.name).slice(0, 120),
                    enabled: false,
                  });
                }}
              >
                {ru ? "Дублировать" : "Duplicate"}
              </Button>
              <Button
                variant="ghost"
                disabled={save.isPending}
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
            error={save.isError ? errorText(save.error) : null}
            initial={editing}
            ru={ru}
            pending={save.isPending}
            onSave={(rule) => save.mutate(rule)}
            onCancel={() => {
              save.reset();
              setEditing(null);
            }}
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
    </>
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
        "No changes required": "Изменения не требуются",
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
