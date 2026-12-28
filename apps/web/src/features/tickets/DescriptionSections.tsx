import { useState } from "react";
import type { Ticket, TicketField } from "@yourtask/contracts";
import { useFields, useTicketType, useUpdateTicket } from "../../api/hooks";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { MarkdownPreview } from "../setup/shared";
import type { OnError } from "./ticket-editor-types";

/** Legacy goal/scope values stay searchable and versioned, presented as description sections. */
export function DescriptionSections({
  ticket,
  frozen,
  onError,
}: {
  ticket: Ticket;
  frozen: boolean;
  onError: OnError;
}) {
  const fields = useFields();
  const type = useTicketType(ticket.typeId);
  return (
    <>
      {(fields.data?.items ?? [])
        .filter(
          (field) =>
            ["feature_goal", "work_scope"].includes(field.key) &&
            type.data?.fieldIds.includes(field.id) &&
            !Object.prototype.hasOwnProperty.call(ticket.descriptionSections ?? {}, field.key) &&
            !ticket.masked.includes(field.key) &&
            !Object.prototype.hasOwnProperty.call(ticket.documentBindings ?? {}, field.key),
        )
        .map((field) => (
          <Section key={field.id} ticket={ticket} field={field} frozen={frozen} onError={onError} />
        ))}
    </>
  );
}
function Section({
  ticket,
  field,
  frozen,
  onError,
}: {
  ticket: Ticket;
  field: TicketField;
  frozen: boolean;
  onError: OnError;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState(ticket);
  const [value, setValue] = useState(String(ticket.values[field.key] ?? ""));
  const update = useUpdateTicket(ticket.key);
  return (
    <section className="form-stack">
      <div className="ticket-section__head">
        <h3>{field.name}</h3>
        {!editing && ticket.permissions.edit && !frozen ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setBase(ticket);
              setValue(String(ticket.values[field.key] ?? ""));
              setEditing(true);
            }}
          >
            {t("ticket.edit")}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!update.isPending)
              update.mutate(
                { version: base.version, values: { [field.key]: value } },
                { onError: onError(base), onSuccess: () => setEditing(false) },
              );
          }}
        >
          <label className="ui-field">
            <span className="ticket-sr-only">{field.name}</span>
            <textarea
              className="ui-input"
              rows={4}
              maxLength={5000}
              disabled={update.isPending}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="ticket-type-actions">
            <Button loading={update.isPending} type="submit">
              {t("ticket.save")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={update.isPending}
              onClick={() => {
                setValue(String(ticket.values[field.key] ?? ""));
                setEditing(false);
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : ticket.values[field.key] ? (
        <MarkdownPreview source={String(ticket.values[field.key])} />
      ) : (
        <p className="ui-field__hint">—</p>
      )}
    </section>
  );
}
