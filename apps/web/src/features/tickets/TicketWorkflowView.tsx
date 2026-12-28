import { canTransition, CANCELLED_OUTCOME, type StatusScheme, type Ticket, type TicketType } from "@yourtask/contracts";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useFields, useSpaces } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { useCanAdministerTask } from "../directory/shared";
import { transitionRequirementText } from "./transitionRequirements";
import { useTransitionReadiness } from "./useTransitionReadiness";

/** A directed list stays readable by keyboard and at phone widths, including long active schemes. */
export function TicketWorkflowView({
  ticket,
  type,
  scheme,
}: {
  ticket: Ticket;
  type: TicketType;
  scheme: StatusScheme;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const readiness = useTransitionReadiness(open && ticket.permissions.status && !ticket.archived ? ticket : null);
  const fields = useFields();
  const spaces = useSpaces();
  const admin = useCanAdministerTask();
  const canConfigure =
    admin || spaces.data?.items.some((space) => space.id === ticket.spaceId && space.rights.includes("configure"));
  const reason = (statusId: string) => {
    if (ticket.archived) return t("ticket.statusArchived");
    if (!ticket.permissions.status) return t("ticket.statusReadOnly");
    if (!canTransition(scheme, ticket.statusId, statusId)) return t("ticket.req.order");
    const choices = readiness.data?.choices.filter((choice) => choice.statusId === statusId);
    if (!choices) return t(readiness.phase === "loading" ? "ticket.readiness.checking" : "ticket.readiness.unknown");
    if (!choices.length) return t("ticket.readiness.unavailable");
    return choices
      .map((choice) => {
        const explanation = choice.blockers.length
          ? [
              ...new Set(
                choice.blockers.map((field) =>
                  transitionRequirementText(
                    field,
                    "",
                    t,
                    (key) => fields.data?.items.find((item) => item.key === key)?.name ?? key,
                    ticket,
                  ),
                ),
              ),
            ].join(" ")
          : t("ticket.readiness.ready");
        return choices.length > 1 && choice.outcome
          ? `${type.outcomes.find((outcome) => outcome.key === choice.outcome)?.label ?? choice.outcome}: ${explanation}`
          : explanation;
      })
      .join(" ");
  };
  return (
    <details className="ticket-workflow-view" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("ticket.workflow.view")}</summary>
      {open ? (
        <div className="ticket-workflow-view__body">
          <p className="ui-field__hint">{t("ticket.workflow.legend")}</p>
          <ol>
            {scheme.statuses.map((status) => {
              const current = status.id === ticket.statusId;
              const outgoing = scheme.statuses.filter(
                (destination) => destination.id !== status.id && canTransition(scheme, status.id, destination.id),
              );
              const incoming = scheme.statuses.filter(
                (source) => source.id !== status.id && canTransition(scheme, source.id, status.id),
              );
              return (
                <li key={status.id} aria-current={current ? "step" : undefined}>
                  <details open={current}>
                    <summary>
                      <strong>{status.name}</strong>
                      {current ? ` — ${t("ticket.workflow.current")}` : ""}
                    </summary>
                    <p className="ui-field__hint">{t("ticket.workflow.outgoing")}</p>
                    {outgoing.length ? (
                      <ul aria-label={t("ticket.workflow.outgoing")}>
                        {outgoing.map((destination) => (
                          <li key={destination.id}>
                            <span>{destination.name}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>{t("ticket.noNext")}</p>
                    )}
                    <p className="ui-field__hint">{t("ticket.workflow.incoming")}</p>
                    {incoming.length ? (
                      <ul aria-label={t("ticket.workflow.incoming")}>
                        {incoming.map((source) => (
                          <li key={source.id}>{source.name}</li>
                        ))}
                      </ul>
                    ) : (
                      <p>{t("ticket.workflow.none")}</p>
                    )}
                  </details>
                  {!current ? <p className="ticket-workflow-view__reason">{reason(status.id)}</p> : null}
                  {status.category === "done" && status.outcomes.includes(CANCELLED_OUTCOME) ? (
                    <p className="ui-field__hint">{t("ticket.workflow.cancellation")}</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {canConfigure ? (
            <Link to={`/types/${encodeURIComponent(type.id)}/scheme?space=${encodeURIComponent(ticket.spaceId)}`}>
              {t("ticket.workflow.settings")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
