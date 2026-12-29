import {
  focusTransitionEditor,
  isWorkflowDenial,
  requirementEditor,
  requirementField,
  transitionRequirementText,
} from "./transitionRequirements";
import {
  ARCHIVE_REASONS,
  CANCELLED_OUTCOME,
  canTransition,
  missingRequirements,
  reviewTarget,
  type ArchiveReason,
  type StatusScheme,
  type Ticket,
  type TicketType,
  type TicketTransition,
} from "@yourtask/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { useFields, useMe, useScheme, useTicketAction, useTicketTypes } from "../../api/hooks";
import { Button, Card, Dialog, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { WipExceptionDialog } from "../boards/WipExceptionDialog";
import { Notice, useErrorText } from "../directory/shared";

import { TransitionDraft, hasInlineTransitionControl } from "./TransitionDraft";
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
            .filter(
              (item) =>
                item.id !== ticket.typeId && item.key.toLowerCase() !== "absence" && item.creationEnabled !== false,
            )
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
  onComment,
  ticket,
  type,
  scheme,
  onError,
}: {
  ticket: Ticket;
  type: TicketType;
  scheme: StatusScheme;
  onComment?: () => void;
  onError: OnError;
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const actorId = useMe().data?.user.id;
  const fields = useFields();
  const transition = useTicketAction<TicketTransition>(ticket.key, "transition");
  const [draft, setDraft] = useState<NonNullable<TicketTransition["changes"]>>({});
  const [baseVersion, setBaseVersion] = useState(ticket.version);
  const sending = useRef(false);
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
  const selectedStatus = scheme.statuses.find((status) => status.id === target);
  const targetStatus = selectedStatus && reviewTarget(selectedStatus, ticket.workflowReview);
  const doneOutcomes = (targetStatus?.outcomes ?? []).filter((key) => key !== CANCELLED_OUTCOME);
  const fieldName = (key: string) => fields.data?.items.find((field) => field.key === key)?.name ?? key;
  const transitionFields = (fields.data?.items ?? []).filter((field) => type.fieldIds.includes(field.id));
  const missing = targetStatus ? missingRequirements(targetStatus, ticket) : [];

  const blocked =
    targetStatus && transition.error instanceof ApiError && isWorkflowDenial(transition.error)
      ? transition.error.problem
      : null;
  const requirements = blocked
    ? (blocked.errors ?? [])
    : missing
        .filter((item) => !hasInlineTransitionControl(requirementField(item), ticket, transitionFields))
        .map((item) => ({ field: requirementField(item), message: "" }));

  function move(reason?: string) {
    if (sending.current || transition.isPending) return;
    sending.current = true;
    setTransitionOverride(false);
    transition.mutate(
      {
        version: baseVersion,
        statusId: target,
        ...(Object.keys(draft).length ? { changes: draft } : {}),
        ...(targetStatus?.category === "done" ? { outcome: outcome || doneOutcomes[0] } : {}),
        ...(reason ? { wipOverride: { reason } } : {}),
      },
      {
        onSettled: () => {
          sending.current = false;
        },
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
              if (!transition.isPending && targetStatus && canTransition(scheme, ticket.statusId, target)) move();
            }}
          >
            <div className="status-transition__row">
              <Select
                label={t("ticket.moveTo")}
                onChange={(e) => {
                  setTarget(e.target.value);
                  setDraft({});
                  setBaseVersion(ticket.version);
                  setOutcome("");
                  transition.reset();
                }}
                value={target}
                disabled={transition.isPending}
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
                  onChange={(e) => {
                    setOutcome(e.target.value);
                    transition.reset();
                  }}
                  value={outcome || doneOutcomes[0]}
                >
                  {doneOutcomes.map((key) => (
                    <option key={key} value={key}>
                      {type.outcomes.find((item) => item.key === key)?.label ?? key}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
            {targetStatus?.responsibleRoles.length ? (
              <p className="ui-field__hint">
                {t("ticket.transitionRoles", {
                  roles: targetStatus.responsibleRoles.map((role) => t(`scheme.role.${role}` as MessageKey)).join(", "),
                })}
              </p>
            ) : null}
            {requirements.length > 0 && (blocked || !transition.isError) ? (
              <div className={blocked ? "ticket-blocked" : "ui-field__hint"} role={blocked ? "alert" : undefined}>
                <strong>{t("ticket.blockedMove", { status: targetStatus?.name ?? "" })}</strong>
                <ul>
                  {requirements.map(({ field, message }, index) => {
                    const editor = requirementEditor(field, ticket, actorId);
                    return (
                      <li className="ticket-requirement" key={field + index}>
                        {transitionRequirementText(field, message, t, fieldName, ticket)}
                        {editor && !onComment ? (
                          <a
                            className="link-action"
                            href={`/tickets/${encodeURIComponent(ticket.key)}${editor === "comments" ? "#new-comment" : editor === "relations" ? "#relations" : ""}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t("board.openTicket")}
                          </a>
                        ) : editor === "comments" ? (
                          onComment && (
                            <Button type="button" variant="ghost" onClick={onComment}>
                              {locale === "ru" ? "Написать комментарий" : "Write a comment"}
                            </Button>
                          )
                        ) : editor ? (
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={(event) => {
                              const root = event.currentTarget.closest(".ticket-page, .ticket-layout");
                              if (root) focusTransitionEditor(root, editor);
                            }}
                          >
                            {locale === "ru" ? "Открыть редактор" : "Open editor"}
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : transition.isError &&
              !blocked &&
              !(transition.error instanceof ApiError && transition.error.code === "version_conflict") ? (
              <Notice error={errorText(transition.error)} onDismiss={() => transition.reset()} />
            ) : null}
            {targetStatus ? (
              <section className="form-stack" aria-label={t("ticket.blockedMove", { status: targetStatus.name })}>
                <TransitionDraft
                  ticket={ticket}
                  target={targetStatus}
                  fields={transitionFields}
                  draft={draft}
                  onChange={setDraft}
                  disabled={transition.isPending}
                  blockers={
                    transition.error instanceof ApiError
                      ? transition.error.problem?.errors?.map((error) => error.field)
                      : []
                  }
                />
                {transition.error instanceof ApiError && transition.error.code === "version_conflict" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={(event) => {
                      setBaseVersion(ticket.version);
                      transition.reset();
                      event.currentTarget.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
                    }}
                  >
                    {locale === "ru" ? "Использовать текущую версию" : "Use current version"}
                  </Button>
                ) : null}
                <div className="ticket-type-actions">
                  <Button
                    disabled={!canTransition(scheme, ticket.statusId, target)}
                    loading={transition.isPending}
                    type="submit"
                  >
                    {t("ticket.move")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={transition.isPending}
                    onClick={() => {
                      setTarget("");
                      setDraft({});
                      setOutcome("");
                      transition.reset();
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </section>
            ) : null}
          </form>
          {transitionOverride ? (
            <WipExceptionDialog onClose={() => setTransitionOverride(false)} onConfirm={move} />
          ) : null}

          <div className="status-secondary-actions">
            {ticket.permissions.archive && (
              <Button
                variant="secondary"
                type="button"
                aria-expanded={action === "archive"}
                onClick={() => setAction(action === "archive" ? null : "archive")}
              >
                {t("ticket.archive")}
              </Button>
            )}
            <Button
              variant="secondary"
              type="button"
              aria-expanded={action === "cancel"}
              onClick={() => setAction(action === "cancel" ? null : "cancel")}
            >
              {t("ticket.cancel")}
            </Button>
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
