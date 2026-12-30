import { TicketModes } from "./TicketModes";
import { ticketAddress } from "./ShareTicket";
import { Prohibit } from "@phosphor-icons/react";
import { CANCELLED_OUTCOME, type Space, type Ticket, type TicketType, type TitleOnlyTicket } from "@yourtask/contracts";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import { useScheme, useSpaces, useTicket, useTicketTypes } from "../../api/hooks";
import { useRework } from "../../api/rework";
import { ticketReturnBoard } from "../../app/TicketDrawer";
import { ErrorState, Loading } from "../../app/states";
import { StudioIcon } from "../../components/StudioIcon";
import { Badge, Button, Input } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice } from "../directory/shared";
import { MechanicHint } from "../onboarding/MechanicHint";
import { ProcessHints } from "../onboarding/ProcessHints";
import { TypeMark } from "../setup/shared";
import { DeletedTicketView, TrashButton } from "../trash/Trash";
import { AbsenceDetails, AbsenceStatus } from "./AbsenceFields";
import { AttachmentsCard } from "./Attachments";
import { CloneTicket } from "./CloneTicket";
import { MergeTicket } from "./MergeTicket";
import { MilestoneButton } from "./MilestoneButton";
import { ReworkPanel } from "./ReworkPanel";
import { SharedWorkPanel } from "./SharedWorkPanel";
import { TicketActivity } from "./TicketActivity";
import { focusTransitionEditor, workflowStep } from "./transitionRequirements";
import { ChecklistEditor, DescriptionEditor, TitleEditor } from "./TicketContentEditors";
import { EmptyTicketSection } from "./TicketDetailControls";
import { PropertiesCard } from "./TicketProperties";
import { ProgressBar, RelationsCard, TitleOnlyView, VisibilityCard } from "./TicketRelations";
import { TicketWorkflowView } from "./TicketWorkflowView";
import { ChangeTypeDialog, StatusCard } from "./TicketWorkflow";
import { creationSpaces } from "./creation-spaces";
import "./ticket-detail.css";

/** Карточка тикета (YT-06): шапка, описание, чеклист, люди, поля, статус, отмена, архив, смена типа. */
export function TicketPage({ onExpand, onDismiss }: { onExpand?: () => void; onDismiss?: () => void } = {}) {
  const { key = "" } = useParams();
  const location = useLocation();
  const returnBoard = ticketReturnBoard(location);
  const ticket = useTicket(key);
  const types = useTicketTypes();
  const spaces = useSpaces();
  const { t, locale } = useI18n();
  const type = types.data?.items.find((item) => item.id === ticket.data?.typeId);
  const space = spaces.data?.items.find((item) => item.id === ticket.data?.spaceId);
  return (
    <section className="page ticket-page" data-drawer={Boolean(onExpand && onDismiss)}>
      {!(onExpand && onDismiss) && (
        <div className="ticket-page__nav">
          <Link
            className="back-link"
            to={
              returnBoard
                ? `${returnBoard.pathname}${returnBoard.search ?? ""}${returnBoard.hash ?? ""}`
                : space
                  ? `/spaces/${space.slug}`
                  : "/"
            }
            state={
              returnBoard
                ? { boardScroll: location.state?.boardScroll, boardFocus: location.state?.boardFocus }
                : undefined
            }
          >
            <StudioIcon name="ArrowLeft" size={16} />
            {returnBoard ? t("common.back") : (space?.name ?? t("common.back"))}
          </Link>
          {ticket.data ? (
            <Link className="nav-link" to={`/spaces/${space?.slug ?? ""}/tree?root=${ticket.data.key}`}>
              <StudioIcon name="TreeStructure" size={16} />
              {t("tree.branch")}
            </Link>
          ) : null}
        </div>
      )}
      {onExpand && onDismiss && (!ticket.data || !type) ? (
        <div className="ticket-panel-fallback">
          <Button
            variant="ghost"
            onClick={onExpand}
            aria-label={locale === "ru" ? "Открыть на всю страницу" : "Open full page"}
          >
            <StudioIcon name="ArrowsOut" size={20} />
          </Button>
          <Button variant="ghost" onClick={onDismiss} aria-label={locale === "ru" ? "Закрыть задачу" : "Close ticket"}>
            <StudioIcon name="X" size={20} />
          </Button>
        </div>
      ) : null}
      {ticket.isPending || types.isPending ? <Loading /> : null}
      {ticket.isError && ticket.error instanceof ApiError && ticket.error.code === "ticket_title_only" ? (
        <TitleOnlyView ticket={ticket.error.problem?.ticket as TitleOnlyTicket} />
      ) : ticket.isError &&
        ticket.error instanceof ApiError &&
        (ticket.error.code === "ticket_in_trash" || ticket.error.code === "ticket_purged") ? (
        <DeletedTicketView error={ticket.error} />
      ) : ticket.isError ? (
        <ErrorState error={ticket.error} />
      ) : null}
      {ticket.data && type ? (
        <TicketView
          onExpand={onExpand}
          onDismiss={onDismiss}
          key={ticket.data.id}
          space={space}
          allowed={creationSpaces(spaces.data?.items)}
          ticket={ticket.data}
          type={type}
        />
      ) : null}
    </section>
  );
}

const FIELD_LABELS: Record<string, MessageKey> = {
  title: "ticket.titleLabel",
  description: "ticket.description",
  checklist: "ticket.checklist",
  values: "ticket.fields",
  priority: "ticket.priority",
  tags: "ticket.tags",
  startDate: "ticket.startDate",
  endDate: "ticket.endDate",
  blocked: "ticket.blocked",
  people: "ticket.people",
  statusId: "ticket.status",
  typeId: "tickets.type",
};

/** Что изменилось между версией, с которой человек начал правку, и актуальной (R-3.1). */
function changedFields(before: Ticket, after: Ticket) {
  return Object.keys(FIELD_LABELS).filter(
    (field) => JSON.stringify(before[field as keyof Ticket]) !== JSON.stringify(after[field as keyof Ticket]),
  );
}

function accessHint({ permissions: p }: Ticket): MessageKey | null {
  if (p.edit || p.status || p.assign || p.dates || p.move || p.trash || p.firstTeam || p.visibility || p.frozen)
    return null;
  if (p.comment) return p.attach ? "ticket.commentAttach" : "ticket.commentOnly";
  return p.attach ? "ticket.attachOnly" : "ticket.readOnly";
}

function TicketView({
  allowed,
  ticket,
  type,
  space,
  onExpand,
  onDismiss,
}: {
  ticket: Ticket;
  type: TicketType;
  allowed: readonly Space[];
  space?: Space | undefined;
  onExpand?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}) {
  const { t, locale } = useI18n();
  const scheme = useScheme(type.id, ticket.spaceId);
  const openComment = useRef<() => void>(null);
  const inPanel = Boolean(onExpand && onDismiss);
  const discussion = (
    <div className="ticket-discussion">
      <TicketActivity ticket={ticket} openComment={openComment} />
    </div>
  );
  const layout = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#new-comment" && ticket.permissions.comment) openComment.current?.();
    if (hash === "#relations" && layout.current) focusTransitionEditor(layout.current, "relations");
  }, [hash, ticket.key, ticket.permissions.comment]);
  const [changingType, setChangingType] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState<"copied" | "manual" | null>(null);
  const manualLink = useRef<HTMLInputElement>(null);
  const ticketUrl = ticketAddress(ticket.key);
  useEffect(() => {
    if (linkFeedback === "copied") {
      const timer = window.setTimeout(() => setLinkFeedback(null), 3000);
      return () => window.clearTimeout(timer);
    }
    if (linkFeedback === "manual") {
      manualLink.current?.focus();
      manualLink.current?.select();
    }
  }, [linkFeedback]);
  const copyLink = async (button: HTMLButtonElement) => {
    const menu = button.closest("details");
    if (menu) {
      menu.open = false;
      menu.querySelector<HTMLElement>("summary")?.focus();
    }
    setLinkFeedback(null);
    try {
      await navigator.clipboard.writeText(ticketUrl);
      setLinkFeedback("copied");
    } catch {
      setLinkFeedback("manual");
    }
  };
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(".ticket-overflow[open]")) {
        if (event instanceof KeyboardEvent && event.key !== "Escape") continue;
        if (event instanceof PointerEvent && menu.contains(event.target as Node)) continue;
        menu.open = false;
        if (event instanceof KeyboardEvent) menu.querySelector<HTMLElement>("summary")?.focus();
      }
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, []);

  const hint = accessHint(ticket);
  const canChangeType = ticket.permissions.edit && !ticket.archived && type.key.toLowerCase() !== "absence";
  const [conflict, setConflict] = useState<string | null>(null);
  const status = scheme.data?.statuses.find((item) => item.id === ticket.statusId);
  const rework = useRework(ticket.key, ticket.reworkAvailable === true);
  const ownBug = rework.data?.bugs.find((bug) => bug.ticket.id === ticket.id);
  const responsibleRoles =
    ownBug?.decision === "before_acceptance" && !ticket.outcome && !ticket.archived
      ? [ownBug.fixState === "waiting_fix" ? "assignees" : "tester"]
      : (status?.responsibleRoles ?? []);
  const outcome = type.outcomes.find((item) => item.key === ticket.outcome);
  const canManageStatus = ticket.archived ? ticket.permissions.archive : ticket.permissions.status;
  const statusSummary = scheme.data && (
    <>
      <span className="ticket-property__label">{t("ticket.status")}</span>
      <span className="ticket-property__value">
        {status?.name ?? "—"}
        {canManageStatus && <StudioIcon name="CaretDown" size={12} />}
      </span>
      <span className="ticket-workflow-step">{workflowStep(scheme.data, ticket, t)}</span>
    </>
  );

  /** Конфликт версий: показываем, кто и что поменял; черновики форм остаются. */
  const onError = (base: Ticket) => (error: unknown) => {
    if (error instanceof ApiError && error.code === "version_conflict" && error.problem?.current) {
      const current = error.problem.current as Ticket;
      setConflict(
        t("ticket.conflict", {
          name: current.updatedBy?.name ?? "?",
          fields: changedFields(base, current)
            .map((field) => t(FIELD_LABELS[field] as MessageKey))
            .join(", "),
        }),
      );
    }
  };

  return (
    <>
      <header className="ticket-header" data-onboarding-anchor="ticket">
        <p className="ticket-header__meta">
          {canChangeType ? (
            <button
              type="button"
              className="ticket-type-action"
              aria-label={t("ticket.changeType")}
              title={t("ticket.changeType")}
              aria-haspopup="dialog"
              onClick={() => setChangingType(true)}
            >
              <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} />
              {type.name}
              <StudioIcon name="CaretDown" size={14} />
            </button>
          ) : (
            <>
              <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} />
              <span>{type.name}</span>
            </>
          )}
          <span className="ticket-key">{ticket.key}</span>
          <Button
            size="sm"
            type="button"
            className="ticket-share"
            variant="ghost"
            aria-label={locale === "ru" ? "Поделиться" : "Share"}
            onClick={(event) => void copyLink(event.currentTarget)}
          >
            <StudioIcon name={linkFeedback === "copied" ? "Check" : "Link"} size={16} />
            <span className="ticket-share-caption" aria-hidden="true">
              <span style={{ visibility: linkFeedback === "copied" ? "hidden" : "visible" }}>
                {locale === "ru" ? "Поделиться" : "Share"}
              </span>
              <span style={{ visibility: linkFeedback === "copied" ? "visible" : "hidden" }}>
                {locale === "ru" ? "Скопировано" : "Copied"}
              </span>
            </span>
          </Button>
          {ticket.legacyNumber ? <span title={t("ticket.legacyNumber")}>{ticket.legacyNumber}</span> : null}
          {ticket.historyIncomplete ? <Badge variant="warning">{t("ticket.historyIncomplete")}</Badge> : null}
          {ticket.importedEstimateReview && ticket.importedSize ? (
            <Badge variant="warning">{t("ticket.importedEstimateReview", { size: ticket.importedSize })}</Badge>
          ) : null}
          {ticket.roadmapGroup ? <Badge variant="neutral">{ticket.roadmapGroup}</Badge> : null}
          {ticket.numbers.map((entry) => (
            <span className="flow-number" key={`${entry.number}-${entry.parentKey ?? ""}`} title={t("flow.hint")}>
              {entry.parentKey
                ? t("flow.numberIn", { number: entry.number, key: entry.parentKey })
                : t("flow.number", { number: entry.number })}
            </span>
          ))}
          {status && type.key.toLowerCase() === "absence" ? (
            <Badge
              variant={status.category === "done" ? "success" : status.category === "in_progress" ? "info" : "neutral"}
            >
              {status.name}
            </Badge>
          ) : null}
          {outcome ? (
            <Badge variant={ticket.outcome === CANCELLED_OUTCOME ? "warning" : "success"}>
              {t("ticket.outcomeShown", { outcome: outcome.label })}
            </Badge>
          ) : type.key.toLowerCase() !== "absence" ? (
            <span className="ticket-outcome-pending">{t("ticket.outcomePending")}</span>
          ) : null}
          {ticket.blocked ? (
            <Badge variant="danger">
              <Prohibit aria-hidden="true" size={12} /> {t("tickets.blockedBadge")}
            </Badge>
          ) : null}
          <span className="ticket-panel-controls">
            <TicketModes spaceSlug={space?.slug} expand={onExpand} />
            {onDismiss && (
              <Button
                title={locale === "ru" ? "Закрыть задачу" : "Close ticket"}
                variant="ghost"
                onClick={onDismiss}
                aria-label={locale === "ru" ? "Закрыть задачу" : "Close ticket"}
              >
                <StudioIcon name="X" size={20} />
              </Button>
            )}
          </span>
        </p>
        <div className="ticket-header__title">
          {type.key.toLowerCase() === "absence" ? (
            <h1>{ticket.title}</h1>
          ) : (
            <TitleEditor onError={onError} ticket={ticket} />
          )}
          <details className="ticket-overflow">
            <summary aria-label={locale === "ru" ? "Действия с тикетом" : "Ticket actions"}>
              <StudioIcon name="DotsThree" size={24} />
            </summary>
            <div className="ticket-header__actions">
              <Button variant="secondary" onClick={(event) => void copyLink(event.currentTarget)}>
                <StudioIcon name="Link" size={16} />
                {t("ticket.copyLink")}
              </Button>
              {type.key.toLowerCase() !== "absence" ? <CloneTicket space={space} ticket={ticket} /> : null}
              {type.key.toLowerCase() !== "absence" ? <MergeTicket ticket={ticket} /> : null}
              <MilestoneButton done={status?.category === "done"} spaceId={ticket.spaceId} ticketKey={ticket.key} />
              <TrashButton space={space} ticket={ticket} />
            </div>
          </details>
        </div>
      </header>
      {linkFeedback === "copied" ? (
        <p className="ticket-sr-only" role="status">
          {t("ticket.linkCopied")}
        </p>
      ) : null}
      {linkFeedback === "manual" ? (
        <Input
          label={t("ticket.copyLinkManually")}
          ref={manualLink}
          readOnly
          value={ticketUrl}
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
      {canChangeType && changingType ? (
        <ChangeTypeDialog ticket={ticket} onError={onError} onClose={() => setChangingType(false)} />
      ) : null}
      {ticket.rollup.progress ? <ProgressBar progress={ticket.rollup.progress} /> : null}
      {ticket.rollup.closeSuggested ? (
        <p className="ticket-banner ticket-banner--suggest" role="status">
          {t("ticket.closeSuggested")}
        </p>
      ) : null}
      {hint ? <p className="ui-field__hint">{t(hint)}</p> : null}
      {conflict ? <Notice error={conflict} onDismiss={() => setConflict(null)} /> : null}
      {ticket.archived ? (
        <p className="ticket-banner" role="status">
          {t("ticket.archivedBanner", { reason: t(`ticket.archive.${ticket.archived.reason}` as MessageKey) })}
        </p>
      ) : null}
      {ticket.cancelReason && ticket.outcome === CANCELLED_OUTCOME ? (
        <p className="ticket-banner" role="status">
          {t("ticket.cancelledBecause", { reason: ticket.cancelReason })}
        </p>
      ) : null}
      {responsibleRoles.length ? (
        <p className="ticket-banner" role="status">
          {t("ticket.awaitingRoles", {
            roles: responsibleRoles.map((role) => t(`scheme.role.${role}` as MessageKey)).join(", "),
          })}
        </p>
      ) : null}
      {type.key.toLowerCase() !== "absence" && (
        <nav className="ticket-jump" aria-label={locale === "ru" ? "Разделы карточки" : "Ticket sections"}>
          {(
            [
              [".ticket-side", locale === "ru" ? "Поля" : "Fields"],
              [".ticket-main", locale === "ru" ? "Описание" : "Description"],
              [".attachments", locale === "ru" ? "Файлы" : "Files"],
              [".ticket-discussion", locale === "ru" ? "Обсуждение" : "Discussion"],
            ] as const
          ).map(([selector, label]) => (
            <button
              key={selector}
              type="button"
              onClick={() => {
                const target = layout.current?.querySelector<HTMLElement>(selector);
                if (!target) return;
                target.tabIndex = -1;
                target.focus({ preventScroll: true });
                target.scrollIntoView({ block: "start" });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      <div className="ticket-layout" ref={layout}>
        <div className="ticket-side">
          {scheme.data && type.key.toLowerCase() === "absence" ? (
            <TicketWorkflowView ticket={ticket} type={type} scheme={scheme.data} />
          ) : null}
          {scheme.data && type.key.toLowerCase() === "absence" ? (
            <AbsenceStatus onError={onError} scheme={scheme.data} ticket={ticket} />
          ) : null}
          {type.key.toLowerCase() !== "absence" ? (
            <PropertiesCard
              onError={onError}
              ticket={ticket}
              type={type}
              statusControl={
                scheme.data ? (
                  <div className="ticket-status-group">
                    {!canManageStatus ? (
                      <div className="ticket-status-control ticket-property--readonly">{statusSummary}</div>
                    ) : (
                      <details className="ticket-status-control">
                        <summary>{statusSummary}</summary>
                        <StatusCard
                          onError={onError}
                          onComment={() => openComment.current?.()}
                          scheme={scheme.data}
                          ticket={ticket}
                          type={type}
                        />
                      </details>
                    )}
                    <TicketWorkflowView ticket={ticket} type={type} scheme={scheme.data} />
                  </div>
                ) : null
              }
            />
          ) : null}
        </div>
        <div className="ticket-main">
          {type.key.toLowerCase() === "absence" ? (
            <AbsenceDetails ticket={ticket} onError={onError} />
          ) : (
            <div data-transition-editor="description" tabIndex={-1}>
              <DescriptionEditor onError={onError} status={status} ticket={ticket} />
            </div>
          )}
          {!inPanel && discussion}
          {type.key.toLowerCase() !== "absence" && (
            <>
              {!ticket.values.team ||
              ticket.relations.children.length ||
              ticket.values.coordinator ||
              ticket.values.involvedTeams ? (
                <SharedWorkPanel ticket={ticket} type={type} />
              ) : null}
              <EmptyTicketSection empty={!ticket.checklist.length} label={t("ticket.checklist")}>
                <ChecklistEditor frozen={Boolean(status?.freezeRequirements)} onError={onError} ticket={ticket} />
              </EmptyTicketSection>
              <EmptyTicketSection
                empty={
                  !ticket.relations.parents.length &&
                  !ticket.relations.children.length &&
                  !ticket.relations.traces.length &&
                  !ticket.relations.links.length
                }
                label={t("relations.title")}
              >
                <div data-transition-editor="relations" tabIndex={-1}>
                  <RelationsCard allowed={allowed} spaceSlug={space?.slug} ticket={ticket} />
                </div>
              </EmptyTicketSection>
              <AttachmentsCard ticket={ticket} />
              {ticket.reworkAvailable ? <ReworkPanel ticket={ticket} /> : null}
            </>
          )}
          <div className="ticket-secondary">
            {type.key.toLowerCase() !== "absence" ? (
              <details className="ticket-access">
                <summary>{t("ticket.visibility")}</summary>
                <VisibilityCard key={`${ticket.id}-${ticket.version}`} ticket={ticket} />
              </details>
            ) : null}
            <details className="ticket-guidance">
              <summary>{locale === "ru" ? "Правила процесса" : "Process guidance"}</summary>
              <MechanicHint id="ticket" />
              <ProcessHints
                targets={[
                  { kind: "type", targetId: ticket.typeId },
                  { kind: "status", targetId: ticket.statusId },
                ]}
              />
            </details>

            <details className="ticket-audit-meta">
              <summary>{locale === "ru" ? "Создание и обновление" : "Created and updated"}</summary>
              <p className="ui-field__hint">
                {t("ticket.created", {
                  name: ticket.createdBy?.name ?? "—",
                  date: new Date(ticket.createdAt).toLocaleString(locale),
                })}{" "}
                · {t("ticket.updated", { date: new Date(ticket.updatedAt).toLocaleString(locale) })}
              </p>
            </details>
          </div>
        </div>
        {inPanel && discussion}
      </div>
    </>
  );
}
