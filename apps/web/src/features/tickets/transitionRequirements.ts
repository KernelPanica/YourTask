import type { EntryRequirement, Ticket } from "@yourtask/contracts";
import type { MessageKey } from "../../i18n";

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;
const known = new Set([
  "description",
  "checklist_done",
  "checklist_present",
  "goal_or_milestone",
  "no_blocking_bugs",
  "bug_report",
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
  ticket?: Pick<Ticket, "people" | "masked">,
): string {
  if (field.startsWith("values.")) return t("ticket.req.field", { name: fieldName(field.slice(7)) });
  const text = known.has(field) ? t(`ticket.req.${field}` as MessageKey) : fallback;
  if (ticket?.masked && (field === "comment.tester" || field === "comment.assignees")) {
    const role = field === "comment.tester" ? "tester" : "assignees";
    if (!ticket.masked.some((key) => key === "people" || key === role || key === `people.${role}`)) {
      const absent = role === "tester" ? ticket.people.tester === null : ticket.people.assignees.length === 0;
      if (absent) return t(`ticket.req.unassigned.${role}`);
    }
  }
  return text;
}

export function requirementField(requirement: EntryRequirement): string {
  if (requirement.kind === "field") return `values.${requirement.fieldKey}`;
  if (requirement.kind === "people" || requirement.kind === "comment") return `${requirement.kind}.${requirement.role}`;
  return requirement.kind;
}
