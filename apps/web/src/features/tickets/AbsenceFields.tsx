import { useAbsenceCapacityFields } from "../../api/absence";
import { useFields, useTicketType } from "../../api/hooks";
import { ValueEditor } from "../setup/fieldValues";
import { OptionPicker } from "@yourworkspace/ui";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { FieldValue, PersonRef, StatusScheme, Ticket } from "@yourtask/contracts";
import { useTicketAction, useUpdateTicket } from "../../api/hooks";
import { Button, Card, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import "./absence.css";

export interface AbsenceDraft {
  personId: string;
  startDate: string;
  endDate: string;
  reason: string;
}

export function AbsenceFields({
  value,
  onChange,
  people,
  reasonVisible = true,
  personDisabled = false,
}: {
  value: AbsenceDraft;
  onChange(change: Partial<AbsenceDraft>): void;
  people: PersonRef[];
  reasonVisible?: boolean;
  personDisabled?: boolean;
}) {
  const { t } = useI18n();
  const reasonId = useId();
  return (
    <>
      <OptionPicker
        label={t("absence.person")}
        value={value.personId}
        disabled={personDisabled}
        onChange={(personId) => onChange({ personId })}
        options={[{ value: "", label: "—" }, ...people.map((person) => ({ value: person.id, label: person.name }))]}
      />
      <div className="ticket-create-fields">
        <Input
          label={t("absence.start")}
          type="date"
          required
          value={value.startDate}
          max={value.endDate || undefined}
          onChange={(event) => onChange({ startDate: event.target.value })}
        />
        <Input
          label={t("absence.end")}
          type="date"
          required
          value={value.endDate}
          min={value.startDate || undefined}
          onChange={(event) => onChange({ endDate: event.target.value })}
        />
      </div>
      {reasonVisible ? (
        <div className="ui-field">
          <label className="ui-field__label" htmlFor={reasonId}>
            {t("absence.reason")}
          </label>
          <textarea
            id={reasonId}
            className="ui-input"
            rows={3}
            maxLength={4000}
            value={value.reason}
            onChange={(event) => onChange({ reason: event.target.value })}
            aria-describedby={`${reasonId}-hint`}
          />
          <p className="ui-field__hint" id={`${reasonId}-hint`}>
            {t("absence.reasonHint")}
          </p>
        </div>
      ) : null}
    </>
  );
}

const draftOf = (ticket: Ticket): AbsenceDraft => ({
  personId: ticket.people.assignees[0]?.id ?? "",
  startDate: ticket.startDate ?? "",
  endDate: ticket.endDate ?? "",
  reason: typeof ticket.values.absence_reason === "string" ? ticket.values.absence_reason : "",
});

export function AbsenceDetails({
  ticket,
  onError,
}: {
  ticket: Ticket;
  onError(base: Ticket): (error: unknown) => void;
}) {
  const { t, locale } = useI18n();
  const canEdit = !ticket.archived && ticket.permissions.edit && ticket.permissions.dates;
  const update = useUpdateTicket(ticket.key);
  const errorText = useErrorText();
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState(ticket);
  const [draft, setDraft] = useState(() => draftOf(ticket));
  const configured = useAbsenceCapacityFields();
  const fields = useFields();
  const type = useTicketType(ticket.typeId);
  const capacity = (fields.data?.items ?? []).filter(
    (f) =>
      configured.data?.keys.includes(f.key) && type.data?.fieldIds.includes(f.id) && !ticket.masked.includes(f.key),
  );
  const [capacityValues, setCapacityValues] = useState<Record<string, FieldValue>>(ticket.values);
  const privateReason = !ticket.masked.includes("absence_reason");
  useEffect(() => {
    if (!editing) {
      setBase(ticket);
      setDraft(draftOf(ticket));
      setCapacityValues(ticket.values);
    }
  }, [ticket, editing]);
  const date = (value: string | null) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString(locale) : "—");
  function submit(event: FormEvent) {
    event.preventDefault();
    update.mutate(
      {
        version: base.version,
        startDate: draft.startDate,
        endDate: draft.endDate,
        values: {
          ...Object.fromEntries(capacity.map((f) => [f.key, capacityValues[f.key] ?? null])),
          ...(privateReason ? { absence_reason: draft.reason } : {}),
        },
      },
      { onSuccess: () => setEditing(false), onError: onError(base) },
    );
  }
  return (
    <Card className="ticket-section">
      <div className="ticket-section__head">
        <h2>{t("absence.period")}</h2>
        {canEdit && !editing ? (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            {t("ticket.edit")}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form className="form-stack" onSubmit={submit}>
          <fieldset className="form-stack" disabled={update.isPending}>
            <AbsenceFields
              value={draft}
              onChange={(change) => setDraft({ ...draft, ...change })}
              people={ticket.people.assignees}
              reasonVisible={privateReason}
              personDisabled
            />
            {capacity.map((field) => (
              <ValueEditor
                key={field.id}
                field={field}
                value={capacityValues[field.key] ?? null}
                onChange={(value) => setCapacityValues({ ...capacityValues, [field.key]: value })}
              />
            ))}
          </fieldset>
          <Notice error={update.isError ? errorText(update.error) : null} onDismiss={() => update.reset()} />
          <div className="dialog-actions">
            <Button variant="secondary" disabled={update.isPending} onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              loading={update.isPending}
              disabled={!draft.personId || !draft.startDate || !draft.endDate || draft.endDate < draft.startDate}
            >
              {t("common.save")}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="absence-details">
          <div>
            <dt>{t("absence.person")}</dt>
            <dd>{ticket.people.assignees.map(({ name }) => name).join(", ")}</dd>
          </div>
          <div>
            <dt>{t("absence.period")}</dt>
            <dd>
              {date(ticket.startDate)} — {date(ticket.endDate)}
            </dd>
          </div>
          {capacity.map((field) => (
            <div key={field.id}>
              <dt>{field.name}</dt>
              <dd>{String(ticket.values[field.key] ?? "—")}</dd>
            </div>
          ))}
          {privateReason && draft.reason ? (
            <div>
              <dt>{t("absence.reason")}</dt>
              <dd className="absence-details__reason">{draft.reason}</dd>
            </div>
          ) : null}
          {ticket.people.watchers.length ? (
            <div>
              <dt>{t("absence.watchers")}</dt>
              <dd>{ticket.people.watchers.map(({ name }) => name).join(", ")}</dd>
            </div>
          ) : null}
        </dl>
      )}
    </Card>
  );
}

export function AbsenceStatus({
  ticket,
  scheme,
  onError,
}: {
  ticket: Ticket;
  scheme: StatusScheme;
  onError(base: Ticket): (error: unknown) => void;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const transition = useTicketAction<{ version: number; statusId: string; outcome: string }>(ticket.key, "transition");
  const current = scheme.statuses.find((status) => status.id === ticket.statusId);
  const done = scheme.statuses.find((status) => status.category === "done");
  return (
    <Card className="ticket-section">
      <h2>{t("ticket.status")}</h2>
      <p>{current?.name}</p>
      {ticket.permissions.status && !ticket.archived && current?.category !== "done" && done ? (
        <Button
          loading={transition.isPending}
          onClick={() =>
            transition.mutate(
              { version: ticket.version, statusId: done.id, outcome: done.outcomes[0] ?? "done" },
              { onError: onError(ticket) },
            )
          }
        >
          {t("absence.complete")}
        </Button>
      ) : null}
      <Notice error={transition.isError ? errorText(transition.error) : null} onDismiss={() => transition.reset()} />
    </Card>
  );
}
