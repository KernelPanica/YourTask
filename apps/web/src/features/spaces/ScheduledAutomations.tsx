import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ScheduledRuleInput, TicketTemplate } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useFields, useScheme, useTicketTypes, useVocabulary } from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { QueryEditor } from "../search/QueryEditor";
type RunLog = { id: string; rule_version: number; at: number; result: string; detail: string; period: string };
type Rule = ScheduledRuleInput & { id: string; version: number };
const empty: ScheduledRuleInput = {
  name: "",
  enabled: false,
  query: "",
  schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
  action: { kind: "create", typeId: "", templateId: "", title: "" },
};
export function ScheduledAutomations({ spaceId }: { spaceId: string }) {
  const { locale } = useI18n(),
    ru = locale === "ru",
    errorText = useErrorText(),
    client = useQueryClient();
  const base = `/api/v1/spaces/${encodeURIComponent(spaceId)}/scheduled-automations`;
  const rules = useQuery({ queryKey: ["scheduled-automations", spaceId], queryFn: () => api<{ items: Rule[] }>(base) });
  const [editing, setEditing] = useState<Rule | ScheduledRuleInput | null>(null),
    [typeId, setTypeId] = useState("");
  const [review, setReview] = useState<{
    ruleId: string;
    ruleVersion: number;
    items: { key: string; result: string; detail: string }[];
  } | null>(null);
  const [previewTicket, setPreviewTicket] = useState("");
  const [log, setLog] = useState<RunLog[] | null>(null);
  const dateFields = useFields();
  const types = useTicketTypes(),
    scheme = useScheme(typeId, spaceId),
    vocabulary = useVocabulary();
  const templates = useQuery({
    queryKey: ["schedule-templates", typeId],
    queryFn: () => api<{ items: TicketTemplate[] }>(`/api/v1/ticket-types/${encodeURIComponent(typeId)}/templates`),
    enabled: Boolean(typeId),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["scheduled-automations", spaceId] });
  const save = useMutation({
    mutationFn: (rule: Rule | ScheduledRuleInput) =>
      api<Rule>(base + ("id" in rule ? `/${rule.id}` : ""), {
        method: "id" in rule ? "PUT" : "POST",
        body: JSON.stringify({
          name: rule.name,
          enabled: rule.enabled,
          query: rule.query,
          schedule: rule.schedule,
          action: rule.action,
          ...("version" in rule ? { version: rule.version } : {}),
        }),
      }),
    onSuccess: async () => {
      setEditing(null);
      setReview(null);
      await refresh();
    },
  });
  const preview = useMutation({
    mutationFn: (rule: Rule) =>
      api<{ ruleVersion: number; items: { key: string; result: string; detail: string }[] }>(
        `${base}/${rule.id}/preview`,
        { method: "POST", body: JSON.stringify({ ticketKey: previewTicket || undefined }) },
      ),
    onSuccess: (result, rule) => setReview({ ...result, ruleId: rule.id }),
  });
  const run = useMutation({
    mutationFn: (id: string) => api<{ applied: number }>(`${base}/${id}/run`, { method: "POST" }),
    onSuccess: refresh,
  });
  const logs = useMutation({
    mutationFn: (id: string) => api<{ items: RunLog[] }>(`${base}/${id}/runs`),
    onSuccess: (result) => setLog(result.items),
  });
  function field(patch: Partial<ScheduledRuleInput>) {
    if (editing) setEditing({ ...editing, ...patch });
  }
  return (
    <Card className="form-stack">
      <h2>{ru ? "Правила по расписанию и датам" : "Scheduled and date rules"}</h2>
      <p>
        {ru
          ? "Новые правила выключены. Проверьте пробный запуск и включите правило отдельно. Переходы соблюдают текущие права автора и условия workflow."
          : "New rules are disabled. Preview first, then enable explicitly. Transitions follow the author's current rights and workflow requirements."}
      </p>
      <Input
        label={ru ? "Карточка для проверки событий" : "Ticket for event preview"}
        value={previewTicket}
        onChange={(event) => setPreviewTicket(event.target.value)}
      />
      {rules.data?.items.map((rule) => (
        <div key={rule.id}>
          <strong>{rule.name}</strong>
          <p>
            {rule.enabled ? (ru ? "Включено" : "Enabled") : ru ? "Выключено" : "Disabled"} · {rule.schedule.timezone}
          </p>
          <div className="button-row">
            <Button
              type="button"
              onClick={() => {
                setEditing(rule);
                setTypeId(rule.action.typeId ?? "");
              }}
            >
              {ru ? "Изменить" : "Edit"}
            </Button>
            <Button type="button" disabled={preview.isPending} onClick={() => preview.mutate(rule)}>
              {ru ? "Пробный запуск" : "Preview"}
            </Button>
            <Button
              type="button"
              disabled={
                save.isPending ||
                (!rule.enabled &&
                  (!review ||
                    review.ruleId !== rule.id ||
                    review.ruleVersion !== rule.version ||
                    review.items.some((item) => item.result !== "ready")))
              }
              onClick={() => save.mutate({ ...rule, enabled: !rule.enabled })}
            >
              {rule.enabled
                ? ru
                  ? "Выключить"
                  : "Disable"
                : ru
                  ? "Включить проверенную версию"
                  : "Enable reviewed version"}
            </Button>
            <Button type="button" disabled={!rule.enabled || run.isPending} onClick={() => run.mutate(rule.id)}>
              {ru ? "Проверить срок запуска" : "Run if due"}
            </Button>
            <Button type="button" onClick={() => logs.mutate(rule.id)}>
              {ru ? "Журнал" : "Run log"}
            </Button>
          </div>
        </div>
      ))}
      {review && (
        <div role="status">
          <p>
            {ru
              ? "Пробный запуск завершён без сохранения карточек и журнала выполнения."
              : "Preview finished without saving tickets or execution receipts."}
          </p>
          <ul>
            {review.items.map((item, i) => (
              <li key={i}>
                {item.key}: {item.result} {item.detail}
              </li>
            ))}
          </ul>
          {!review.items.length && (
            <p>{ru ? "Сейчас запуск не наступил или нет подходящих карточек." : "Not due now, or no tickets match."}</p>
          )}
        </div>
      )}
      {log && (
        <ul aria-label={ru ? "Журнал запусков" : "Run history"}>
          {log.map((item) => (
            <li key={item.id}>
              {new Date(item.at).toLocaleString(locale)}:{" "}
              {item.result === "applied"
                ? ru
                  ? "Выполнено"
                  : "Applied"
                : item.result === "failed"
                  ? ru
                    ? "Ошибка"
                    : "Failed"
                  : item.result}{" "}
              {item.detail} ({ru ? "Версия" : "Version"} {item.rule_version})
            </li>
          ))}
          {!log.length && <li>{ru ? "Запусков пока нет" : "No runs yet"}</li>}
        </ul>
      )}
      {run.isSuccess && (
        <p role="status">
          {ru ? "Применено действий" : "Actions applied"}: {run.data.applied}.{" "}
          {ru ? "Подробности доступны в журнале." : "See the run log for details."}
        </p>
      )}
      {!editing ? (
        <Button
          type="button"
          onClick={() => {
            setEditing(structuredClone(empty));
            setTypeId("");
          }}
        >
          {ru ? "Добавить расписание" : "Add schedule"}
        </Button>
      ) : (
        <div className="form-stack">
          <Input
            label={ru ? "Название правила" : "Rule name"}
            value={editing.name}
            onChange={(event) => field({ name: event.target.value })}
          />
          <Select
            label={ru ? "Запуск" : "Trigger"}
            value={editing.schedule.kind}
            onChange={(event) =>
              field({
                schedule: {
                  ...editing.schedule,
                  kind: event.target.value as ScheduledRuleInput["schedule"]["kind"],
                  weekday: 5,
                  event: "ticket_created",
                  dateField: "endDate",
                  offsetDays: 1,
                },
              })
            }
          >
            <option value="daily">{ru ? "Ежедневно" : "Daily"}</option>
            <option value="weekly">{ru ? "Еженедельно" : "Weekly"}</option>
            <option value="event">{ru ? "По событию" : "Event"}</option>
            <option value="date_field">{ru ? "По дате поля" : "Date field"}</option>
          </Select>
          {editing.schedule.kind === "event" && (
            <Select
              label={ru ? "Событие" : "Event"}
              value={editing.schedule.event ?? "ticket_created"}
              onChange={(event) =>
                field({
                  schedule: { ...editing.schedule, event: event.target.value as "ticket_created" | "status_changed" },
                })
              }
            >
              <option value="ticket_created">{ru ? "Создание карточки" : "Issue created"}</option>
              <option value="status_changed">{ru ? "Смена статуса" : "Status changed"}</option>
            </Select>
          )}
          <Input
            label={ru ? "Часовой пояс IANA" : "IANA timezone"}
            value={editing.schedule.timezone}
            onChange={(event) => field({ schedule: { ...editing.schedule, timezone: event.target.value } })}
          />
          <div className="form-row">
            <Input
              type="number"
              min={0}
              max={23}
              label={ru ? "Час" : "Hour"}
              value={editing.schedule.hour}
              onChange={(event) => field({ schedule: { ...editing.schedule, hour: Number(event.target.value) } })}
            />
            <Input
              type="number"
              min={0}
              max={59}
              label={ru ? "Минута" : "Minute"}
              value={editing.schedule.minute}
              onChange={(event) => field({ schedule: { ...editing.schedule, minute: Number(event.target.value) } })}
            />
          </div>
          {editing.schedule.kind === "weekly" && (
            <Select
              label={ru ? "День недели" : "Weekday"}
              value={editing.schedule.weekday ?? 5}
              onChange={(event) => field({ schedule: { ...editing.schedule, weekday: Number(event.target.value) } })}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                <option key={day} value={day}>
                  {new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
                    new Date(Date.UTC(2026, 0, 4 + day)),
                  )}
                </option>
              ))}
            </Select>
          )}
          {editing.schedule.kind === "date_field" && (
            <>
              <Select
                label={ru ? "Поле даты" : "Date field"}
                value={editing.schedule.dateField ?? ""}
                onChange={(event) => field({ schedule: { ...editing.schedule, dateField: event.target.value } })}
              >
                <option value="">{ru ? "Выберите поле" : "Choose a field"}</option>
                <option value="startDate">{ru ? "Первый день / начало" : "Start date"}</option>
                <option value="endDate">{ru ? "Последний день / окончание" : "End date"}</option>
                {dateFields.data?.items
                  .filter((field) => field.kind === "date")
                  .map((field) => (
                    <option key={field.key} value={field.key}>
                      {field.name}
                    </option>
                  ))}
              </Select>
              <Input
                type="number"
                min={-3660}
                max={3660}
                label={ru ? "Дней после даты" : "Days after date"}
                value={editing.schedule.offsetDays ?? 0}
                onChange={(event) =>
                  field({ schedule: { ...editing.schedule, offsetDays: Number(event.target.value) } })
                }
              />
            </>
          )}
          <Select
            label={ru ? "Действие" : "Action"}
            value={editing.action.kind}
            onChange={(event) =>
              field({
                action:
                  event.target.value === "create"
                    ? { kind: "create", typeId, templateId: "", title: "" }
                    : { kind: "transition", statusId: "" },
              })
            }
          >
            <option value="create">{ru ? "Создать по шаблону" : "Create from template"}</option>
            <option value="transition">{ru ? "Переход по workflow" : "Workflow transition"}</option>
          </Select>
          <Select
            label={ru ? "Тип карточки" : "Ticket type"}
            value={typeId}
            onChange={(event) => {
              setTypeId(event.target.value);
              if (editing.action.kind === "create")
                field({ action: { ...editing.action, typeId: event.target.value, templateId: "" } });
              else field({ action: { ...editing.action, typeId: event.target.value, statusId: "", outcome: "" } });
            }}
          >
            <option value="">{ru ? "Выберите тип" : "Choose a type"}</option>
            {types.data?.items.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </Select>
          {["event", "date_field"].includes(editing.schedule.kind) && editing.action.kind === "create" && (
            <QueryEditor
              value={editing.query}
              onChange={(query) => field({ query })}
              onSubmit={(query) => field({ query })}
              vocabulary={vocabulary.data}
            />
          )}
          {editing.action.kind === "create" ? (
            <>
              <Input
                label={ru ? "Заголовок новой карточки" : "New ticket title"}
                value={editing.action.title}
                onChange={(event) => {
                  if (editing.action.kind === "create")
                    field({ action: { ...editing.action, title: event.target.value } });
                }}
              />
              <Select
                label={ru ? "Шаблон" : "Template"}
                value={editing.action.templateId}
                onChange={(event) => {
                  if (editing.action.kind === "create")
                    field({ action: { ...editing.action, templateId: event.target.value } });
                }}
              >
                <option value="">{ru ? "Выберите шаблон" : "Choose a template"}</option>
                {templates.data?.items.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </Select>
            </>
          ) : (
            <>
              <QueryEditor
                value={editing.query}
                onChange={(query) => field({ query })}
                onSubmit={(query) => field({ query })}
                vocabulary={vocabulary.data}
              />
              <Select
                label={ru ? "Целевой статус" : "Target status"}
                value={editing.action.statusId}
                onChange={(event) => {
                  if (editing.action.kind === "transition")
                    field({ action: { ...editing.action, statusId: event.target.value } });
                }}
              >
                <option value="">{ru ? "Выберите статус" : "Choose a status"}</option>
                {scheme.data?.statuses.map((status) => (
                  <option key={status.id} value={status.id}>
                    {status.name}
                  </option>
                ))}
              </Select>
              <Input
                label={ru ? "Резолюция перехода (при необходимости)" : "Transition outcome (if needed)"}
                value={editing.action.outcome ?? ""}
                onChange={(event) => {
                  if (editing.action.kind === "transition")
                    field({ action: { ...editing.action, outcome: event.target.value } });
                }}
              />
            </>
          )}
          <div className="button-row">
            <Button type="button" disabled={save.isPending} onClick={() => save.mutate({ ...editing, enabled: false })}>
              {ru ? "Сохранить выключенным" : "Save disabled"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
              {ru ? "Отмена" : "Cancel"}
            </Button>
          </div>
        </div>
      )}
      <Notice
        error={
          save.error || preview.error || run.error || logs.error || rules.error
            ? errorText(save.error ?? preview.error ?? run.error ?? logs.error ?? rules.error)
            : null
        }
        onDismiss={() => {
          save.reset();
          preview.reset();
          run.reset();
          logs.reset();
        }}
      />
    </Card>
  );
}
