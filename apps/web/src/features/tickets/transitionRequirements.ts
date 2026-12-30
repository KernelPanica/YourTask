import {
  CANCELLED_OUTCOME,
  requirementMasked,
  canTransition,
  type EntryRequirement,
  type StatusScheme,
  type Ticket,
} from "@yourtask/contracts";
import type { MessageKey } from "../../i18n";

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;
/** A workflow hint, not a promise that all entry requirements have been met. */
export function workflowStep(
  scheme: Pick<StatusScheme, "statuses" | "strictOrder">,
  ticket: Pick<Ticket, "statusId" | "archived" | "outcome"> & { permissions: Pick<Ticket["permissions"], "status"> },
  t: Translate,
) {
  if (ticket.archived) return t("ticket.statusArchived");
  if (!ticket.permissions.status) return t("ticket.statusReadOnly");
  const index = scheme.statuses.findIndex((status) => status.id === ticket.statusId);
  if (index < 0) return t("ticket.noNext");
  if (scheme.statuses[index]?.category === "done")
    return ticket.outcome === CANCELLED_OUTCOME ? t("ticket.closedWithoutCompletion") : t("ticket.finished");
  const next = scheme.statuses
    .slice(index + 1)
    .find(
      (status) =>
        canTransition(scheme, ticket.statusId, status.id) &&
        (status.category !== "done" || status.outcomes.some((key) => key !== CANCELLED_OUTCOME)),
    );
  return next ? t("ticket.nextStep", { name: next.name }) : t("ticket.noNext");
}

/** Only workflow-specific denials have actionable details. Ordinary access errors stay generic. */
export function isWorkflowDenial(error: {
  code: string;
  problem?: { errors?: readonly { field: string }[] | undefined } | undefined;
}) {
  return (
    error.code === "transition_blocked" ||
    (error.code === "forbidden" &&
      error.problem?.errors?.some(
        ({ field }) => field === "rework_owner" || field === "rework_submission" || field === "rework_tester",
      ))
  );
}

const known = new Set([
  "rework_tester",
  "rework_submission",
  "rework_owner",
  "rework_test",
  "description",
  "checklist_done",
  "checklist_present",
  "goal_or_milestone",
  "no_blocking_bugs",
  "bug_report",
  "linked_complete",
  "tester_if_required",
  "comment",
  "comment.tester",
  "comment.assignees",
  "people.tester",
  "people.assignees",
  "people.customer",
]);

/** Shared wording for server blockers and local entry requirements. */
export function transitionRequirementText(
  field: string,
  fallback: string,
  t: Translate,
  fieldName: (key: string) => string,
  ticket?: Pick<Ticket, "people" | "masked" | "reviewPolicy"> & Partial<Pick<Ticket, "checklist">>,
): string {
  if (field === "hidden") return t("ticket.req.hidden");
  if (field === "unavailable") return t("ticket.readiness.unavailable");
  if (field === "statusId" && !fallback) return t("ticket.req.order");
  if (ticket && requirementMasked(field, ticket.masked)) return t("ticket.req.hidden");
  if (field === "statusId" && fallback === "strict order") return t("ticket.req.order");
  if (field === "statusId" && fallback === "rework stays in Test") return t("ticket.req.rework_test");
  if (field === "checklist_done" && ticket?.checklist?.some((item) => item.childKey && !item.done))
    return t(
      ticket.checklist.some((item) => !item.childKey && !item.done)
        ? "ticket.req.mixedChecklist"
        : "ticket.req.childOpen",
    );
  if (field.startsWith("values.")) return t("ticket.req.field", { name: fieldName(field.slice(7)) });
  const text = known.has(field) ? t(`ticket.req.${field}` as MessageKey) : fallback;
  if (ticket?.masked && (field === "comment.tester" || field === "comment.assignees")) {
    const role = field === "comment.tester" ? "tester" : "assignees";
    const assigned = commentParticipants(ticket, role);
    if (assigned?.length === 0) return t(`ticket.req.unassigned.${role}`);
    if (role === "tester" && ticket.reviewPolicy === "all" && assigned && assigned.length > 1)
      return t("ticket.req.comment.allTesters");
  }
  return text;
}

export { requirementMasked };

function commentParticipants(ticket: Pick<Ticket, "people" | "masked">, role: "tester" | "assignees") {
  if (requirementMasked("people." + role, ticket.masked)) return null;
  if (role === "assignees") return ticket.people.assignees;
  return ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : []);
}

/** Only suggest actions the signed-in person can take. The server rechecks the transition. */
export function requirementEditor(
  field: string,
  ticket: Pick<Ticket, "people" | "masked" | "permissions">,
  actorId?: string,
) {
  const { permissions } = ticket;
  if (requirementMasked(field, ticket.masked)) return null;
  if (field === "comment.assignees" || field === "comment.tester") {
    const role = field === "comment.tester" ? "tester" : "assignees";
    const assigned = commentParticipants(ticket, role);
    if (assigned?.length === 0) return (role === "tester" ? permissions.edit : permissions.assign) ? role : null;
    return actorId && permissions.comment && assigned?.some((person) => person.id === actorId) ? "comments" : null;
  }
  if (field === "people.assignees") return permissions.assign ? "assignees" : null;
  if (field === "people.tester" || field === "tester_if_required") return permissions.edit ? "tester" : null;
  if (field === "people.customer") return permissions.edit ? "customer" : null;
  if (field === "description" || field === "bug_report") return permissions.edit ? "description" : null;
  if (field === "goal_or_milestone" || field === "no_blocking_bugs" || field === "linked_complete") return "relations";
  return null;
}

export function requirementField(requirement: EntryRequirement): string {
  if (requirement.kind === "field") return `values.${requirement.fieldKey}`;
  if (requirement.kind === "people" || requirement.kind === "comment") return `${requirement.kind}.${requirement.role}`;
  return requirement.kind;
}

/** Reveal the existing editor including every disclosure ancestor before moving keyboard focus. */
export function focusTransitionEditor(root: Element, editor: string): void {
  const target = Array.from(root.querySelectorAll<HTMLElement>("[data-transition-editor]")).find(
    (element) => element.dataset.transitionEditor === editor,
  );
  if (!target) return;
  for (let ancestor: Element | null = target; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
  }
  const disclosure = target.querySelector("details");
  if (disclosure) disclosure.open = true;
  target.focus();
  target.scrollIntoView?.({ block: "center", behavior: "smooth" });
}
