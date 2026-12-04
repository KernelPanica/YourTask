import { CreateRecordForm, OptionPicker } from "@yourworkspace/ui";
import { TicketTypeSelect } from "../tickets/TicketTypeSelect";
import { ParentSuggestions, useParentSuggestions } from "../tickets/ParentSuggestions";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CANCELLED_OUTCOME, canTransition, missingRequirements, type Ticket } from "@yourtask/contracts";
import { ApiError } from "../../api/client";
import { useAbsencePeople } from "../../api/absence";
import {
  useFields,
  useMe,
  useQuickCreate,
  useScheme,
  useSpaces,
  useTicketAction,
  useTicketTypes,
} from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { Button, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { AbsenceFields, type AbsenceDraft } from "../tickets/AbsenceFields";

export type PaletteAction = "create" | "assign" | "status" | "child" | "parent";
type Props = {
  action: PaletteAction;
  ticket?: Ticket | undefined;
  spaceId?: string | undefined;
  onDone: (ticket: Ticket, navigate: boolean) => void;
};

/** Inline forms deliberately leave Escape and focus trapping to the palette. */
export function PaletteActions({ action, ticket, spaceId, onDone }: Props) {
  const { t } = useI18n();
  if (action === "create" || action === "child" || action === "parent") {
    if (action !== "create" && !ticket) return <p role="status">{t("palette.noContext")}</p>;
    if (action === "parent" && !ticket?.permissions.move) return <p role="status">{t("error.forbidden")}</p>;
    return (
      <CreateAction
        key={`${action}:${ticket?.key ?? ""}`}
        action={action}
        ticket={ticket}
        spaceId={spaceId}
        onDone={onDone}
      />
    );
  }
  if (!ticket) return <p role="status">{t("palette.noContext")}</p>;
  return action === "assign" ? (
    <AssignAction key={ticket.key} ticket={ticket} onDone={onDone} />
  ) : (
    <StatusAction key={ticket.key} ticket={ticket} onDone={onDone} />
  );
}

function CreateAction({ action, ticket, spaceId, onDone }: Props) {
  const { t } = useI18n();
  const spaces = useSpaces();
  const types = useTicketTypes();
  const me = useMe();
  const create = useQuickCreate();
  const errorText = useErrorText();
  const formRef = useRef<HTMLFormElement>(null);
  const [title, setTitle] = useState("");
  const [selectedSpace, setSelectedSpace] = useState(spaceId ?? ticket?.spaceId ?? "");
  const [selectedType, setSelectedType] = useState("");
  const [absence, setAbsence] = useState<AbsenceDraft>({
    personId: "",
    startDate: "",
    endDate: "",
    reason: "",
  });
  const allowedSpaces = (spaces.data?.items ?? []).filter((space) => space.rights.includes("create"));
  const space = allowedSpaces.find((item) => item.id === selectedSpace) ?? allowedSpaces[0];
  const allowedTypes = (types.data?.items ?? []).filter(
    (type) => action === "create" || type.key.toLowerCase() !== "absence",
  );
  const type =
    allowedTypes.find((item) => item.id === selectedType) ??
    allowedTypes.find((item) => item.key === (action === "parent" ? "epic" : "task")) ??
    allowedTypes.find((item) => item.id === ticket?.typeId) ??
    allowedTypes[0];
  const isAbsence = type?.key.toLowerCase() === "absence";
  const suggestions = useParentSuggestions(
    { spaceId: space?.id ?? "", typeId: type?.id ?? "", title: title.trim() },
    action === "create" && !isAbsence && !create.isPending,
  );
  const people = useAbsencePeople(isAbsence);
  const personId = absence.personId || me.data?.user.id || "";
  const ready = Boolean(
    space &&
      type &&
      (isAbsence
        ? personId &&
          absence.startDate &&
          absence.endDate &&
          absence.endDate >= absence.startDate &&
          !people.isPending &&
          !people.isError
        : title.trim()),
  );
  const loading = spaces.isPending || types.isPending;
  useEffect(() => {
    if (!loading) formRef.current?.querySelector<HTMLElement>("input, select")?.focus();
  }, [loading, isAbsence]);
  if (loading) return <Loading />;
  if (spaces.isError) return <ErrorState error={spaces.error} onRetry={() => void spaces.refetch()} />;
  if (types.isError) return <ErrorState error={types.error} onRetry={() => void types.refetch()} />;
  if (!space) return <p role="status">{t("palette.noCreateSpace")}</p>;
  if (!type) return <p role="status">{t("palette.noQuickTypes")}</p>;
  const label =
    action === "child"
      ? t("relations.newChild")
      : action === "parent"
        ? t("relations.newParent")
        : t("tickets.create");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !space || !type || create.isPending) return;
    create.mutate(
      {
        spaceId: space.id,
        typeId: type.id,
        title: isAbsence ? type.name : title.trim(),
        ...(suggestions.parentKey ? { parentKey: suggestions.parentKey } : {}),
        ...(action === "child" && ticket ? { parentKey: ticket.key } : {}),
        ...(action === "parent" && ticket ? { childKey: ticket.key } : {}),
        ...(isAbsence
          ? {
              startDate: absence.startDate,
              endDate: absence.endDate,
              people: { assigneeIds: [personId] },
              values: { absence_reason: absence.reason },
            }
          : {}),
      },
      { onSuccess: (created) => onDone(created, true) },
    );
  }
  return (
    <CreateRecordForm
      label={label}
      className="palette-action"
      ref={formRef}
      onSubmit={submit}
      pending={create.isPending}
      {...(isAbsence
        ? {}
        : {
            titleField: {
              label: action === "create" ? t("tickets.quickTitle") : label,
              value: title,
              onChange: setTitle,
              required: true,
              maxLength: 500,
              autoFocus: true,
            },
          })}
      actions={
        <Button type="submit" disabled={!ready} loading={create.isPending}>
          {label}
        </Button>
      }
    >
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
      <fieldset
        className={action === "create" ? "form-stack" : "form-stack palette-related-fields"}
        disabled={create.isPending}
      >
        <div className="yws-create-record-selectors">
          <TicketTypeSelect
            label={t("tickets.type")}
            types={allowedTypes}
            value={type.id}
            onChange={setSelectedType}
          />
          <OptionPicker
            label={t("search.space")}
            value={space.id}
            onChange={setSelectedSpace}
            options={allowedSpaces.map((item) => ({ value: item.id, label: item.name }))}
          />
        </div>
        {isAbsence ? (
          <>
            <AbsenceFields
              value={{ ...absence, personId }}
              onChange={(change) => setAbsence((old) => ({ ...old, ...change }))}
              people={people.data?.items ?? []}
            />
            {people.isPending ? <Loading /> : null}
            {people.isError ? (
              <ErrorState error={people.error} onRetry={() => void people.refetch()} />
            ) : null}
          </>
        ) : null}
        <ParentSuggestions suggestions={suggestions} />
      </fieldset>
    </CreateRecordForm>
  );
}

function AssignAction({ ticket, onDone }: { ticket: Ticket; onDone: Props["onDone"] }) {
  const { t } = useI18n();
  const me = useMe();
  const assign = useTicketAction<{ version: number }>(ticket.key, "assign-me");
  const errorText = useErrorText();
  if (!ticket.permissions.assign || ticket.archived) return <p role="status">{t("error.forbidden")}</p>;
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  if (ticket.people.assignees.some((person) => person.id === me.data?.user.id))
    return <p role="status">{t("palette.alreadyAssigned")}</p>;
  return (
    <form
      aria-label={t("ticket.assignMe")}
      className="form-stack palette-action"
      onSubmit={(event) => {
        event.preventDefault();
        if (!assign.isPending)
          assign.mutate({ version: ticket.version }, { onSuccess: (updated) => onDone(updated, false) });
      }}
    >
      <p>
        {ticket.key} · {ticket.title}
      </p>
      <Notice error={assign.isError ? errorText(assign.error) : null} onDismiss={() => assign.reset()} />
      <Button autoFocus type="submit" loading={assign.isPending}>
        {t("ticket.assignMe")}
      </Button>
    </form>
  );
}

function StatusAction({ ticket, onDone }: { ticket: Ticket; onDone: Props["onDone"] }) {
  const { t } = useI18n();
  const scheme = useScheme(ticket.typeId, ticket.spaceId);
  const types = useTicketTypes();
  const fields = useFields();
  const transition = useTicketAction<{ version: number; statusId: string; outcome?: string }>(ticket.key, "transition");
  const cancel = useTicketAction<{ version: number; reason: string }>(ticket.key, "cancel");
  const errorText = useErrorText();
  const [selected, setSelected] = useState("");
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const targets =
    scheme.data?.statuses.filter(
      (status) => status.id !== ticket.statusId && canTransition(scheme.data!, ticket.statusId, status.id),
    ) ?? [];
  const target = targets.find((status) => status.id === selected) ?? targets[0];
  const outcomes = (target?.outcomes ?? []).filter((key) => key !== CANCELLED_OUTCOME);
  const chosenOutcome = outcomes.includes(outcome) ? outcome : outcomes[0];
  const missing = target
    ? missingRequirements(target, { ...ticket, outcome: target.category === "done" ? (chosenOutcome ?? null) : null })
    : [];
  const pending = transition.isPending || cancel.isPending;
  const canCancel =
    types.data?.items.find((type) => type.id === ticket.typeId)?.key.toLowerCase() !== "absence" &&
    scheme.data?.statuses.some((status) => status.category === "done" && status.outcomes.includes(CANCELLED_OUTCOME));
  const fieldName = (key: string) => fields.data?.items.find((field) => field.key === key)?.name ?? key;
  const requirementText = (field: string, fallback: string) =>
    field.startsWith("values.")
      ? t("ticket.req.field", { name: fieldName(field.slice(7)) })
      : field.startsWith("comment.")
        ? t(`ticket.req.comment.${field.slice(8)}` as MessageKey)
        : field.startsWith("people.")
          ? t(`ticket.req.people.${field.slice(7)}` as MessageKey)
          : [
                "description",
                "checklist_done",
                "checklist_present",
                "goal_or_milestone",
                "no_blocking_bugs",
                "bug_report",
                "tester_if_required",
                "comment",
              ].includes(field)
            ? t(`ticket.req.${field}` as MessageKey)
            : fallback;
  const blocked =
    transition.error instanceof ApiError && transition.error.code === "transition_blocked"
      ? (transition.error.problem?.errors ?? [])
      : [];
  if (!ticket.permissions.status || ticket.archived) return <p role="status">{t("ticket.statusReadOnly")}</p>;
  if (scheme.isPending || types.isPending) return <Loading />;
  if (scheme.isError) return <ErrorState error={scheme.error} onRetry={() => void scheme.refetch()} />;
  if (types.isError) return <ErrorState error={types.error} onRetry={() => void types.refetch()} />;
  return (
    <div className="form-stack palette-action">
      {target ? (
        <form
          className="form-stack"
          aria-label={t("ticket.moveTo")}
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || missing.length || (target.category === "done" && !chosenOutcome)) return;
            transition.mutate(
              {
                version: ticket.version,
                statusId: target.id,
                ...(target.category === "done" ? { outcome: chosenOutcome } : {}),
              },
              { onSuccess: (updated) => onDone(updated, false) },
            );
          }}
        >
          <Select
            autoFocus
            label={t("ticket.moveTo")}
            disabled={pending}
            value={target.id}
            onChange={(event) => {
              setSelected(event.target.value);
              setOutcome("");
            }}
          >
            {targets.map((status) => (
              <option key={status.id} value={status.id}>
                {status.name}
              </option>
            ))}
          </Select>
          {target.category === "done" ? (
            <Select
              label={t("ticket.outcome")}
              disabled={pending}
              value={chosenOutcome ?? ""}
              onChange={(event) => setOutcome(event.target.value)}
            >
              {outcomes.map((key) => (
                <option key={key} value={key}>
                  {types.data?.items
                    .find((type) => type.id === ticket.typeId)
                    ?.outcomes.find((item) => item.key === key)?.label ?? key}
                </option>
              ))}
            </Select>
          ) : null}
          {missing.length ? (
            <div className="ui-field__hint" role="status">
              <strong>{t("ticket.blockedMove", { status: target.name })}</strong>
              <ul>
                {missing.map((requirement, index) => (
                  <li key={index}>
                    {requirement.kind === "field"
                      ? t("ticket.req.field", { name: fieldName(requirement.fieldKey) })
                      : requirement.kind === "people"
                        ? t(`ticket.req.people.${requirement.role}` as MessageKey)
                        : requirement.kind === "comment"
                          ? t(`ticket.req.comment.${requirement.role}` as MessageKey)
                          : t(`ticket.req.${requirement.kind}` as MessageKey)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Notice
            error={transition.isError ? errorText(transition.error) : null}
            onDismiss={() => transition.reset()}
          />
          {blocked.length ? (
            <ul role="alert">
              {blocked.map((item, index) => (
                <li key={index}>{requirementText(item.field, item.message)}</li>
              ))}
            </ul>
          ) : null}
          <Button
            type="submit"
            disabled={pending || Boolean(missing.length) || (target.category === "done" && !chosenOutcome)}
            loading={transition.isPending}
          >
            {t("ticket.move")}
          </Button>
        </form>
      ) : (
        <p role="status">{t("palette.noTransitions")}</p>
      )}
      {canCancel ? (
        <form
          className="form-stack"
          aria-label={t("ticket.cancel")}
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && reason.trim())
              cancel.mutate(
                { version: ticket.version, reason: reason.trim() },
                { onSuccess: (updated) => onDone(updated, false) },
              );
          }}
        >
          <Input
            label={t("ticket.cancelReason")}
            autoFocus={!target}
            required
            maxLength={1000}
            disabled={pending}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <Notice error={cancel.isError ? errorText(cancel.error) : null} onDismiss={() => cancel.reset()} />
          <Button type="submit" variant="danger" disabled={pending || !reason.trim()} loading={cancel.isPending}>
            {t("ticket.cancel")}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
