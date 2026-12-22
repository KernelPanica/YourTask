import {
  ARCHIVE_REASONS,
  CANCELLED_OUTCOME,
  canTransition,
  missingRequirements,
  type ArchiveReason,
  type StatusScheme,
  type Ticket,
  type TicketType,
} from "@yourtask/contracts";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { useFields, useScheme, useTicketAction, useTicketTypes } from "../../api/hooks";
import { Button, Card, Dialog, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { WipExceptionDialog } from "../boards/WipExceptionDialog";
import { Notice, useErrorText } from "../directory/shared";

import type { OnError } from "./ticket-editor-types";

export function ChangeTypeDialog({ ticket, onError, onClose }: { ticket: Ticket; onError: OnError; onClose(): void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const types = useTicketTypes();
  const changeType = useTicketAction<{ version: number; typeId: string; statusId?: string }>(ticket.key, "change-type");
  const [newType, setNewType] = useState("");
  const [choice, setChoice] = useState<string[] | null>(null);
  const [chosenStatus, setChosenStatus] = useState("");
  const newScheme = useScheme(newType, ticket.spaceId);

  return (
    <Dialog
      open
      title={t("ticket.changeType")}
      onClose={() => {
        if (!changeType.isPending) onClose();
      }}
    >
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!newType || changeType.isPending || (choice && !chosenStatus)) return;
          changeType.mutate(
            { version: ticket.version, typeId: newType, ...(choice && chosenStatus ? { statusId: chosenStatus } : {}) },
            {
              onSuccess: onClose,
              onError: (error) => {
                if (error instanceof ApiError && error.code === "status_choice_required") {
                  setChoice(error.problem?.candidates ?? []);
                  setChosenStatus("");
                } else {
                  onError(ticket)(error);
                  if (error instanceof ApiError && error.code === "version_conflict") onClose();
                }
              },
            },
          );
        }}
      >
        <Select
          disabled={changeType.isPending}
          label={t("ticket.changeTypeTo")}
          onChange={(e) => {
            changeType.reset();
            setNewType(e.target.value);
            setChoice(null);
          }}
          value={newType}
        >
          <option value="">—</option>
          {(types.data?.items ?? [])
            .filter((item) => item.id !== ticket.typeId && item.key.toLowerCase() !== "absence")
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </Select>
        {choice ? (
          <Select
            label={t("ticket.chooseStatus")}
            onChange={(e) => setChosenStatus(e.target.value)}
            value={chosenStatus}
          >
            <option value="">—</option>
            {choice.map((id) => (
              <option key={id} value={id}>
                {newScheme.data?.statuses.find((status) => status.id === id)?.name ?? id}
              </option>
            ))}
          </Select>
        ) : null}
        {changeType.isError &&
        !(changeType.error instanceof ApiError && changeType.error.code === "status_choice_required") ? (
          <Notice error={errorText(changeType.error)} onDismiss={changeType.reset} />
        ) : null}
        <div className="ticket-type-actions">
          <Button variant="secondary" type="button" disabled={changeType.isPending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!newType || Boolean(choice && !chosenStatus)} loading={changeType.isPending} type="submit">
            {t("ticket.changeType")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function StatusCard({
  ticket,
  type,
  scheme,
  onError,
}: {
  ticket: Ticket;
  type: TicketType;
  scheme: StatusScheme;
  onError: OnError;
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const fields = useFields();
  const transition = useTicketAction<{
    version: number;
    statusId: string;
    outcome?: string;
    wipOverride?: { reason: string };
  }>(ticket.key, "transition");
  const [transitionOverride, setTransitionOverride] = useState(false);
  const cancel = useTicketAction<{ version: number; reason: string }>(ticket.key, "cancel");
  const archive = useTicketAction<{ version: number; reason: ArchiveReason }>(ticket.key, "archive");
  const unarchive = useTicketAction<{ version: number }>(ticket.key, "unarchive");
  const others = scheme.statuses.filter((status) => status.id !== ticket.statusId);
  const [target, setTarget] = useState("");
  const [action, setAction] = useState<"archive" | "cancel" | null>(null);
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const [archiveReason, setArchiveReason] = useState<ArchiveReason>("postponed");
  useEffect(() => {
    setTarget("");
    setOutcome("");
    setAction(null);
  }, [ticket.statusId]);
  const targetStatus = scheme.statuses.find((status) => status.id === target);
  const doneOutcomes = (targetStatus?.outcomes ?? []).filter((key) => key !== CANCELLED_OUTCOME);
  const fieldName = (key: string) => fields.data?.items.find((field) => field.key === key)?.name ?? key;
  const missing = targetStatus ? missingRequirements(targetStatus, ticket) : [];

  /** Ошибка перехода человеческим языком: что заполнить, по полям. */
  const blocked =
    transition.error instanceof ApiError && transition.error.code === "transition_blocked" && targetStatus
      ? {
          title: t("ticket.blockedMove", { status: targetStatus.name }),
          items: (transition.error.problem?.errors ?? []).map((error) =>
            error.field.startsWith("values.")
              ? t("ticket.req.field", { name: fieldName(error.field.slice(7)) })
              : error.field.startsWith("people.")
                ? t(`ticket.req.people.${error.field.slice(7)}` as MessageKey)
                : [
                      "description",
                      "checklist_done",
                      "checklist_present",
                      "goal_or_milestone",
                      "no_blocking_bugs",
                      "bug_report",
                      "tester_if_required",
                      "comment",
                    ].includes(error.field)
                  ? t(`ticket.req.${error.field}` as MessageKey)
                  : error.message,
          ),
        }
      : null;

  function move(reason?: string) {
    setTransitionOverride(false);
    transition.mutate(
      {
        version: ticket.version,
        statusId: target,
        ...(targetStatus?.category === "done" ? { outcome: outcome || doneOutcomes[0] } : {}),
        ...(reason ? { wipOverride: { reason } } : {}),
      },
      {
        onError: (error) => {
          if (error instanceof ApiError && error.code === "wip_blocked" && error.problem?.wip?.canOverride) {
            setTransitionOverride(true);
          } else {
            onError(ticket)(error);
          }
        },
      },
    );
  }

  if (!ticket.permissions.status && !(ticket.archived && ticket.permissions.archive)) {
    return (
      <Card className="ticket-section">
        <p className="ui-field__hint">{t(ticket.archived ? "ticket.statusArchived" : "ticket.statusReadOnly")}</p>
      </Card>
    );
  }

  return (
    <Card className="ticket-section ticket-workflow">
      {ticket.archived ? (
        <Button
          loading={unarchive.isPending}
          onClick={() => unarchive.mutate({ version: ticket.version }, { onError: onError(ticket) })}
        >
          {t("ticket.unarchive")}
        </Button>
      ) : (
        <>
          <form
            className="status-transition"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (targetStatus && canTransition(scheme, ticket.statusId, target)) move();
            }}
          >
            <div className="status-transition__row">
              <Select
                label={t("ticket.moveTo")}
                onChange={(e) => {
                  setTarget(e.target.value);
                  setOutcome("");
                  transition.reset();
                }}
                value={target}
              >
                <option value="" disabled>
                  {locale === "ru" ? "Выберите статус" : "Choose status"}
                </option>
                {others.map((status) => (
                  <option
                    disabled={!canTransition(scheme, ticket.statusId, status.id)}
                    key={status.id}
                    value={status.id}
                  >
                    {status.name}
                  </option>
                ))}
              </Select>
              {targetStatus?.category === "done" ? (
                <Select
                  label={t("ticket.outcome")}
                  onChange={(e) => setOutcome(e.target.value)}
                  value={outcome || doneOutcomes[0]}
                >
                  {doneOutcomes.map((key) => (
                    <option key={key} value={key}>
                      {type.outcomes.find((item) => item.key === key)?.label ?? key}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Button
                disabled={!targetStatus || !canTransition(scheme, ticket.statusId, target)}
                loading={transition.isPending}
                type="submit"
              >
                {t("ticket.move")}
              </Button>
            </div>
            {targetStatus?.responsibleRoles.length ? (
              <p className="ui-field__hint">
                {t("ticket.awaitingRoles", {
                  roles: targetStatus.responsibleRoles.map((role) => t(`scheme.role.${role}` as MessageKey)).join(", "),
                })}
              </p>
            ) : null}
            {missing.length ? (
              <div className="ui-field__hint">
                <strong>{t("ticket.blockedMove", { status: targetStatus?.name ?? "" })}</strong>
                <ul>
                  {missing.map((requirement, index) => (
                    <li key={index}>
                      {requirement.kind === "field"
                        ? t("ticket.req.field", { name: fieldName(requirement.fieldKey) })
                        : requirement.kind === "people"
                          ? t(`ticket.req.people.${requirement.role}` as MessageKey)
                          : t(`ticket.req.${requirement.kind}` as MessageKey)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {blocked ? (
              <div className="ticket-blocked" role="alert">
                <strong>{blocked.title}</strong>
                <ul>
                  {blocked.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : transition.isError &&
              !(transition.error instanceof ApiError && transition.error.code === "version_conflict") ? (
              <Notice error={errorText(transition.error)} onDismiss={() => transition.reset()} />
            ) : null}
          </form>
          {transitionOverride ? (
            <WipExceptionDialog onClose={() => setTransitionOverride(false)} onConfirm={move} />
          ) : null}

          <div className="status-secondary-actions">
            {ticket.permissions.archive && (
              <button
                type="button"
                aria-expanded={action === "archive"}
                onClick={() => setAction(action === "archive" ? null : "archive")}
              >
                {t("ticket.archive")}
              </button>
            )}
            <button
              type="button"
              aria-expanded={action === "cancel"}
              onClick={() => setAction(action === "cancel" ? null : "cancel")}
            >
              {t("ticket.cancel")}
            </button>
          </div>
          <form
            hidden={action !== "cancel"}
            className="status-secondary-form"
            onSubmit={(event) => {
              event.preventDefault();
              cancel.mutate(
                { version: ticket.version, reason },
                {
                  onSuccess: () => {
                    setReason("");
                    setAction(null);
                  },
                  onError: onError(ticket),
                },
              );
            }}
          >
            <Input
              label={t("ticket.cancelReason")}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              required
              value={reason}
            />
            {cancel.isError && !(cancel.error instanceof ApiError && cancel.error.code === "version_conflict") ? (
              <Notice error={errorText(cancel.error)} onDismiss={() => cancel.reset()} />
            ) : null}
            <Button loading={cancel.isPending} disabled={!reason.trim()} type="submit" variant="danger">
              {t("ticket.cancelConfirm")}
            </Button>
          </form>

          {ticket.permissions.archive ? (
            <form
              hidden={action !== "archive"}
              className="status-secondary-form"
              onSubmit={(event) => {
                event.preventDefault();
                archive.mutate({ version: ticket.version, reason: archiveReason }, { onError: onError(ticket) });
              }}
            >
              <Select
                label={t("ticket.archiveReason")}
                onChange={(e) => setArchiveReason(e.target.value as ArchiveReason)}
                value={archiveReason}
              >
                {ARCHIVE_REASONS.map((item) => (
                  <option key={item} value={item}>
                    {t(`ticket.archive.${item}` as MessageKey)}
                  </option>
                ))}
              </Select>
              <Button loading={archive.isPending} type="submit" variant="secondary">
                {t("ticket.archive")}
              </Button>
            </form>
          ) : null}
        </>
      )}
    </Card>
  );
}
