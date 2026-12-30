import type { BoardCard, FieldValue, Ticket, TicketSummary } from "@yourtask/contracts";
import { useState } from "react";
import { useFields, usePeople, useScheme, useTicket, useTicketTypes } from "../../api/hooks";
import { Button, Dialog, Input } from "../../components/ui";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import { ValueEditor } from "../setup/fieldValues";
import { InlineTicketEditor, PriorityChoices, TicketPeopleInput } from "./TicketDetailControls";
import { StatusCard } from "./TicketWorkflow";

type Hints = BoardCard["permissions"] | TicketSummary["permissions"];
export function QuickEditTicket({ ticketKey, permissions }: { ticketKey: string; permissions: Hints }) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const label = (ru ? "Быстро изменить" : "Quick edit") + " · " + ticketKey;
  const [selected, setSelected] = useState<string | null>(null);
  if (!permissions) return null;
  const actions = [
    ...(permissions.edit
      ? ([
          ["priority", ru ? "Приоритет" : "Priority"],
          ["title", ru ? "Название" : "Title"],
        ] as const)
      : []),
    ...(permissions.assign ? ([["assignees", ru ? "Исполнители" : "Assignees"]] as const) : []),
    ...(permissions.dates
      ? ([
          ["start", ru ? "Начало" : "Start"],
          ["due", ru ? "Окончание" : "End"],
        ] as const)
      : []),
    ...(permissions.status ? ([["status", ru ? "Статус" : "Status"]] as const) : []),
  ];
  if (!actions.length) return null;
  const close = () => setSelected(null);
  return (
    <>
      <button
        className="ticket-facade-action"
        title={label}
        aria-label={label}
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setSelected(actions[0]![0]);
        }}
      >
        <StudioIcon name="PencilSimple" size={16} />
      </button>
      {selected !== null && (
        <Dialog open title={label} className="ticket-quick-dialog" onClose={close}>
          <div className="ticket-quick-fields" role="group" aria-label={ru ? "Изменяемое поле" : "Field to edit"}>
            {actions.map(([key, name]) => (
              <button type="button" key={key} aria-pressed={selected === key} onClick={() => setSelected(key)}>
                {name}
              </button>
            ))}
          </div>
          <InlineEditor key={selected} ticketKey={ticketKey} column={selected} close={close} modal />
        </Dialog>
      )}
    </>
  );
}

type EditorOptions = { column: string; close(): void; modal?: boolean };
export function InlineEditor({ ticketKey, ...options }: { ticketKey: string } & EditorOptions) {
  const ticket = useTicket(ticketKey);
  const errorText = useErrorText();
  if (ticket.isPending) return <span role="status">…</span>;
  if (ticket.isError) return <span role="alert">{errorText(ticket.error)}</span>;
  return (
    <div className="ticket-result-table__editor">
      <LoadedEditor ticket={ticket.data} {...options} />
    </div>
  );
}

function LoadedEditor({ ticket, column, close, modal = false }: { ticket: Ticket } & EditorOptions) {
  const { locale, t } = useI18n();
  const ru = locale === "ru";
  const types = useTicketTypes();
  const fields = useFields();
  const scheme = useScheme(ticket.typeId, ticket.spaceId);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();
  const fieldKey = column.startsWith("field:") ? column.slice(6) : null;
  const field = fields.data?.items.find((item) => item.key === fieldKey);
  const type = types.data?.items.find((item) => item.id === ticket.typeId);
  const right =
    column === "assignees"
      ? ticket.permissions.assign
      : column === "status"
        ? ticket.permissions.status
        : ["start", "due"].includes(column)
          ? ticket.permissions.dates
          : ticket.permissions.edit;
  if (
    (fieldKey && (types.isPending || fields.isPending)) ||
    (column === "status" && (types.isPending || scheme.isPending))
  )
    return <span role="status">…</span>;
  const forbidden =
    !right ||
    !!ticket.archived ||
    (fieldKey &&
      (!type?.fieldIds.includes(field?.id ?? "") ||
        ticket.masked.includes(fieldKey) ||
        Object.hasOwn(ticket.documentBindings ?? {}, fieldKey))) ||
    ((column === "start" || column === "due") &&
      ticket.masked.some((key) => key === "due_date" || key === (column === "start" ? "startDate" : "endDate")));
  const dismiss = (
    <Button type="button" variant="ghost" onClick={close}>
      {ru ? "Закрыть" : "Close"}
    </Button>
  );
  if (forbidden)
    return (
      <div>
        <p role="alert">
          {ru
            ? "Это поле недоступно для редактирования."
            : "This field cannot be edited with your current permissions."}
        </p>
        {dismiss}
      </div>
    );
  if (column === "status")
    return (
      <>
        {scheme.data && type ? (
          <StatusCard
            ticket={ticket}
            type={type}
            scheme={scheme.data}
            onError={() => (failure) => setError(errorText(failure))}
          />
        ) : (
          <p role="alert">{errorText(scheme.error ?? types.error)}</p>
        )}
        {error && <p role="alert">{error}</p>}
        {dismiss}
      </>
    );
  const common = { ticket, close, surface: modal ? ("dialog" as const) : ("table" as const) };
  if (column === "priority")
    return (
      <InlineTicketEditor
        {...common}
        label={t("ticket.priority")}
        initial={ticket.priority}
        patch={(priority) => ({ priority })}
      >
        {(priority, _, choose) => <PriorityChoices value={priority} choose={choose} />}
      </InlineTicketEditor>
    );
  if (column === "assignees")
    return (
      <InlineTicketEditor
        {...common}
        label={t("ticket.assignees")}
        initial={ticket.people.assignees.map((p) => p.id)}
        patch={(assigneeIds) => ({ people: { assigneeIds } })}
      >
        {(value, change) => <AssignmentEditor ticket={ticket} value={value} onChange={change} />}
      </InlineTicketEditor>
    );
  if (field)
    return (
      <InlineTicketEditor<FieldValue>
        {...common}
        label={field.name}
        initial={ticket.values[field.key] ?? null}
        patch={(value) => ({ values: { [field.key]: value } })}
      >
        {(value, change) => <ValueEditor field={field} value={value} onChange={change} />}
      </InlineTicketEditor>
    );
  const date = column === "start" || column === "due";
  const label =
    column === "start"
      ? ru
        ? "Начало"
        : "Start date"
      : column === "due"
        ? ru
          ? "Срок"
          : "Due date"
        : ru
          ? "Название"
          : "Title";
  return (
    <InlineTicketEditor
      {...common}
      label={label}
      initial={date ? ((column === "start" ? ticket.startDate : ticket.endDate) ?? "") : ticket.title}
      patch={(value) =>
        column === "start"
          ? { startDate: value || null }
          : column === "due"
            ? { endDate: value || null }
            : { title: value }
      }
    >
      {(value, change) => (
        <Input
          type={date ? "date" : "text"}
          label={label}
          value={value}
          maxLength={500}
          onChange={(event) => change(event.target.value)}
          required={!date}
        />
      )}
    </InlineTicketEditor>
  );
}

function AssignmentEditor({
  ticket,
  value,
  onChange,
}: {
  ticket: Ticket;
  value: string[];
  onChange(ids: string[]): void;
}) {
  const { t } = useI18n();
  const people = usePeople();
  const options = [
    ...new Map(
      [...ticket.people.assignees, ...(people.data?.items ?? [])].map((person) => [person.id, person]),
    ).values(),
  ].map((person) => ({
    id: person.id,
    label: person.name,
    hint: person.email ?? undefined,
    inactive: person.deactivated,
  }));
  return <TicketPeopleInput label={t("ticket.assignees")} options={options} value={value} onChange={onChange} />;
}
