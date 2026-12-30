import type { Ticket, TicketField, TicketTransition, WorkflowStatus, EntryRequirement } from "@yourtask/contracts";
import { DocumentSlot } from "./DocumentSlot";
import { missingRequirements } from "@yourtask/contracts";
import { usePeople } from "../../api/hooks";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ValueEditor } from "../setup/fieldValues";
import { TicketPeopleInput } from "./TicketDetailControls";
import { requirementField, requirementMasked } from "./transitionRequirements";

type Changes = NonNullable<TicketTransition["changes"]>;

/** A local editor replaces only its own pre-submit hint, never a server or external-workflow warning. */
export function hasInlineTransitionControl(field: string, ticket: Ticket, fields: readonly TicketField[]) {
  if (requirementMasked(field, ticket.masked)) return false;
  if (field.startsWith("values.")) return ticket.permissions.edit && fields.some((item) => item.key === field.slice(7));
  if (field === "description") return ticket.permissions.edit;
  if (field === "people.assignees") return ticket.permissions.assign;
  if (["people.tester", "people.customer", "tester_if_required"].includes(field)) return ticket.permissions.edit;
  if (field === "checklist_present") return ticket.permissions.edit;
  if (field === "checklist_done")
    return ticket.permissions.edit && !ticket.checklist.some((item) => item.childKey && !item.done);
  return false;
}

/** Controlled local draft: ordinary editors and workflow share the server validators. */
export function TransitionDraft({
  ticket,
  target,
  fields,
  draft,
  onChange,
  disabled,
  blockers = [],
}: {
  ticket: Ticket;
  target: WorkflowStatus;
  fields: TicketField[];
  draft: Changes;
  onChange(value: Changes): void;
  disabled: boolean;
  blockers?: string[] | undefined;
}) {
  const { locale, t } = useI18n();
  const people = usePeople();
  // Keep the original missing controls mounted while typing; successful fields need no re-entry.
  const additional: EntryRequirement[] = blockers.flatMap((field): EntryRequirement[] => {
    if (field.startsWith("values.")) return [{ kind: "field", fieldKey: field.slice(7) }];
    if (["description", "checklist_done", "checklist_present", "bug_report", "tester_if_required"].includes(field))
      return [{ kind: field } as EntryRequirement];
    if (field.startsWith("people.") && ["assignees", "tester", "customer"].includes(field.slice(7)))
      return [{ kind: "people", role: field.slice(7) as "assignees" | "tester" | "customer" }];
    return [];
  });
  target = {
    ...target,
    requirements: [...target.requirements, ...additional].filter(
      (item, index, list) => list.findIndex((other) => JSON.stringify(other) === JSON.stringify(item)) === index,
    ),
  };
  const missingLocal = missingRequirements(target, ticket);
  const missing = target.requirements.filter((item) => {
    if (requirementMasked(requirementField(item), ticket.masked)) return false;
    if (item.kind === "field" && Object.hasOwn(ticket.documentBindings ?? {}, item.fieldKey))
      return missingLocal.includes(item);
    return missingLocal.includes(item) || blockers.includes(requirementField(item));
  });
  const formRequirements = missing.filter((item) => hasInlineTransitionControl(requirementField(item), ticket, fields));
  const localSubject = {
    ...ticket,
    values: { ...ticket.values, ...draft.values },
    description: draft.description ?? ticket.description,
    checklist: draft.checklist ?? ticket.checklist,
    people: {
      ...ticket.people,
      assignees: draft.people?.assigneeIds ?? ticket.people.assignees,
      tester: draft.people?.reviewerIds ? (draft.people.reviewerIds[0] ?? null) : ticket.people.tester,
      customer: draft.people?.customerIds ? (draft.people.customerIds[0] ?? null) : ticket.people.customer,
    },
  };
  const incomplete = missingRequirements({ requirements: formRequirements }, localSubject).length;
  const completed = formRequirements.length - incomplete;
  const set = (patch: Changes) => onChange({ ...draft, ...patch });
  return (
    <fieldset className="plain-fieldset form-stack ticket-transition-draft" disabled={disabled}>
      {formRequirements.length ? (
        <p className="ticket-transition-draft__progress" aria-live="polite" aria-atomic="true">
          <strong>
            {locale === "ru"
              ? `Заполнено в форме: ${completed} из ${formRequirements.length}`
              : `Filled in form: ${completed} of ${formRequirements.length}`}
          </strong>
          <span>
            {locale === "ru"
              ? "Сервер проверит условия при переводе."
              : "The server will validate requirements when you move."}
          </span>
        </p>
      ) : null}
      {missing.map((requirement, index) => {
        if (requirement.kind === "field") {
          const field = fields.find((item) => item.key === requirement.fieldKey);
          if (!field) return null;
          if (Object.hasOwn(ticket.documentBindings ?? {}, field.key))
            return <DocumentSlot ticket={ticket} field={field} key={field.id} />;
          return (
            <fieldset className="plain-fieldset" key={field.id} disabled={!ticket.permissions.edit}>
              <ValueEditor
                field={field}
                value={draft.values?.[field.key] ?? ticket.values[field.key] ?? null}
                onChange={(value) => set({ values: { ...draft.values, [field.key]: value } })}
              />
            </fieldset>
          );
        }
        if (requirement.kind === "description" || requirement.kind === "bug_report")
          return (
            <label className="ui-field" key={index}>
              <span className="ui-field__label">{locale === "ru" ? "Описание" : "Description"}</span>
              <textarea
                className="ui-input"
                rows={3}
                disabled={!ticket.permissions.edit}
                maxLength={100000}
                value={draft.description ?? ticket.description}
                onChange={(event) => set({ description: event.target.value })}
              />
            </label>
          );
        if (requirement.kind === "people" || requirement.kind === "tester_if_required") {
          const role = requirement.kind === "people" ? requirement.role : "tester";
          if (role !== "assignees" && role !== "tester" && role !== "customer") return null;
          const key = role === "assignees" ? "assigneeIds" : role === "tester" ? "reviewerIds" : "customerIds";
          const retained =
            role === "assignees"
              ? ticket.people.assignees
              : role === "tester"
                ? (ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : []))
                : (ticket.people.customers ?? (ticket.people.customer ? [ticket.people.customer] : []));
          const options = [
            ...new Map([...(people.data?.items ?? []), ...retained].map((person) => [person.id, person])).values(),
          ].map((person) => ({ id: person.id, label: person.name, inactive: person.deactivated }));
          const label =
            role === "customer"
              ? t("ticket.customer")
              : role === "tester"
                ? t("ticket.tester")
                : t("scheme.role.assignees");
          return (
            <fieldset
              key={index}
              className="plain-fieldset ticket-transition-people"
              disabled={role === "assignees" ? !ticket.permissions.assign : !ticket.permissions.edit}
            >
              <legend className="ui-field__label">{label}</legend>
              <TicketPeopleInput
                label={label}
                options={options}
                value={draft.people?.[key] ?? retained.map((person) => person.id)}
                onChange={(value) => set({ people: { ...draft.people, [key]: value } })}
              />
            </fieldset>
          );
        }
        return null;
      })}
      {missing.some((item) => item.kind === "checklist_done" || item.kind === "checklist_present") ? (
        <fieldset className="plain-fieldset form-stack" disabled={!ticket.permissions.edit}>
          {(draft.checklist ?? ticket.checklist).map((item, index, list) => {
            if (item.childKey) {
              const visible = ticket.relations?.children.find(
                (child) => child.available && !child.titleOnly && child.key === item.childKey,
              );
              return (
                <div key={item.id} className="ticket-child-requirement">
                  <span>{item.text}</span>
                  {!item.done &&
                    (visible?.available ? (
                      <a
                        className="link-action"
                        href={`/tickets/${encodeURIComponent(visible.key)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("ticket.req.openChild", { key: visible.key })}
                      </a>
                    ) : (
                      <span className="ui-field__hint">{t("ticket.req.childAutomatic")}</span>
                    ))}
                </div>
              );
            }
            return (
              <div key={item.id} className="form-stack">
                <label>
                  <input
                    type="checkbox"
                    disabled={!ticket.permissions.edit}
                    checked={item.done}
                    onChange={(event) =>
                      set({
                        checklist: list.map((entry, i) =>
                          i === index ? { ...entry, done: event.target.checked } : entry,
                        ),
                      })
                    }
                  />
                  {item.text}
                </label>
              </div>
            );
          })}
          {!ticket.checklist.length ? (
            <Input
              label={locale === "ru" ? "Критерий готовности" : "Completion criterion"}
              value={draft.checklist?.[0]?.text ?? ""}
              onChange={(event) =>
                set({ checklist: [{ id: "draft-criterion", text: event.target.value, done: false }] })
              }
            />
          ) : null}
          {draft.checklist?.length && !ticket.checklist.length ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => set({ checklist: draft.checklist!.map((item) => ({ ...item, done: true })) })}
            >
              {locale === "ru" ? "Выполнено" : "Complete"}
            </Button>
          ) : null}
        </fieldset>
      ) : null}
    </fieldset>
  );
}
