import { workflowTypeBindings, workflowFieldKey, workflowReview } from "./workflow-bindings.js";
import { conditionalTarget, foldedTag } from "./workflow-conditions.js";
import {
  missingRequirements,
  requirementMasked,
  type EntryRequirement,
  type Ticket,
  type WorkflowStatus,
} from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { type TicketRow } from "./ticket-row.js";
import { documentBindings } from "../attachments/purposes.js";

const REQUIREMENT_TEXT: Record<EntryRequirement["kind"], string> = {
  field: "fill in the field",
  linked_complete: "complete the configured linked work, including its required evidence",
  people: "assign",
  description: "fill in the description",
  checklist_done: "tick every checklist item",
  checklist_present: "add acceptance criteria to the checklist",
  goal_or_milestone: "add a Goal as a parent or higher in the tree",
  tester_if_required: "assign a tester when testing is required",
  no_blocking_bugs: "resolve acceptance-blocking bugs and decide what to do with undecided bugs",
  bug_report: "complete the bug report and link the feature",
  comment: "add a comment from the responsible role",
};

function bugReportSections(description: string) {
  const sections = new Map<string, string>();
  let heading = "";
  for (const line of description.split(/\r?\n/)) {
    const match = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (match?.[1]) {
      heading = match[1].toLocaleLowerCase("ru");
    } else if (heading) {
      const content = line.replace(/^\s*(?:[-*+]\s*|\d+[.)]\s*)/, "").trim();
      if (content) sections.set(heading, [sections.get(heading), content].filter(Boolean).join(" "));
    }
  }
  return sections;
}

/** Незаполненное обязательное на входе блокирует переход понятной ошибкой. */
export async function assertTicketRequirements(
  db: Database,
  access: ReturnType<typeof accessService>,
  target: WorkflowStatus,
  ticket: Ticket,
  viewer?: UserRow,
  prepared?: {
    resolvedTarget?: WorkflowStatus;
    masked?: readonly string[] | undefined;
    inherited?: EntryRequirement[];
  },
) {
  target = prepared?.resolvedTarget ?? (await conditionalTarget(db, target, ticket, prepared?.inherited));
  const config = (await workflowTypeBindings(db, ticket.typeId)).config;
  async function hasCompleteBugReport(ticket: Ticket) {
    if (await db.prepare("SELECT 1 FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL").get(ticket.id)) {
      return true;
    }
    const sections = bugReportSections(ticket.description);
    if (!config.reportSections.length || !config.causeLinkTypeId) return false;
    for (const section of config.reportSections) {
      const key = await workflowFieldKey(db, ticket.typeId, section.fieldId);
      const value = section.fieldId
        ? key
          ? ticket.values[key]
          : null
        : section.headings.map((h) => sections.get(h.toLocaleLowerCase("ru"))).find(Boolean);
      const complete = typeof value === "string" && value.trim() && value.trim() !== section.placeholder;
      if (
        !complete &&
        !(
          section.id === config.evidenceSectionId &&
          (await db.prepare("SELECT 1 FROM attachments WHERE ticket_id=? LIMIT 1").get(ticket.id))
        )
      )
        return false;
    }
    return Boolean(
      await db
        .prepare(
          `SELECT 1 FROM ticket_links l JOIN link_types lt ON lt.id = l.type_id
       JOIN tickets feature ON feature.id = l.from_id
       WHERE l.to_id = ? AND lt.id = ? AND feature.deleted_at IS NULL LIMIT 1`,
        )
        .get(ticket.id, config.causeLinkTypeId),
    );
  }

  const byId = async (id: string) =>
    (await db.prepare("SELECT status_changed_at FROM tickets WHERE id = ?").get(id)) as Pick<
      TicketRow,
      "status_changed_at"
    >;
  if (!target.requirements.length) return;
  const kinds = new Set(target.requirements.map(({ kind }) => kind));
  const goal =
    kinds.has("goal_or_milestone") &&
    (await db
      .prepare(
        `SELECT 1 FROM ticket_closure c JOIN tickets t ON t.id = c.ancestor_id JOIN ticket_types ty ON ty.id = t.type_id
     WHERE c.descendant_id = ? AND c.depth > 0 AND ty.id = ? AND t.deleted_at IS NULL LIMIT 1`,
      )
      .get(ticket.id, config.goalTypeId));
  const linkedBugs =
    kinds.has("no_blocking_bugs") && config.bugTypeId && config.causeLinkTypeId
      ? ((await db
          .prepare(
            `SELECT b.id,b.key,b.type_id,b.field_values,r.decision FROM ticket_links l JOIN tickets b ON b.id=l.to_id JOIN scheme_statuses s ON s.id=b.status_id LEFT JOIN ticket_rework r ON r.ticket_id=b.id WHERE l.from_id=? AND l.type_id=? AND b.type_id=? AND b.deleted_at IS NULL AND s.category<>'done'`,
          )
          .all(ticket.id, config.causeLinkTypeId, config.bugTypeId)) as {
          id: string;
          key: string;
          type_id: string;
          field_values: string;
          decision: string | null;
        }[])
      : [];
  const rule =
    config.bugTypeId && linkedBugs.some((b) => !b.decision)
      ? (await workflowTypeBindings(db, config.bugTypeId)).config.decision
      : null;
  const decisionKey =
    config.bugTypeId && rule
      ? await workflowFieldKey(db, config.bugTypeId, rule.fieldId, Object.values(rule.options))
      : null;
  const blockingBugs = linkedBugs.filter((b) => {
    if (b.decision) return b.decision !== "later" && b.decision !== "wont_fix";
    if (!decisionKey || !rule) return true;
    const decision = JSON.parse(b.field_values)[decisionKey];
    return decision !== rule.options.later && decision !== rule.options.wont_fix;
  });
  if (kinds.has("no_blocking_bugs") && (!config.bugTypeId || !config.causeLinkTypeId))
    throw new AppError(422, "transition_blocked", "Configure linked bug workflow bindings before completing this work");
  const hasComment = async (role: "assignees" | "tester") => {
    if (
      !target.requirements.some(
        (requirement) =>
          requirement.kind === "comment" &&
          requirement.role === role &&
          (!requirement.outcome || requirement.outcome === ticket.outcome),
      )
    )
      return false;
    let since = (await byId(ticket.id)).status_changed_at;
    const excluded = new Set<string>();
    if (role === "tester") {
      const attempt = (await db
        .prepare(
          "SELECT to_value FROM ticket_history WHERE ticket_id=? AND field='reviewSubmission' ORDER BY id DESC LIMIT 1",
        )
        .get(ticket.id)) as { to_value: string } | undefined;
      if (attempt) {
        const boundary = JSON.parse(attempt.to_value).raw as { startedAt: number; excludedCommentIds: string[] };
        since = Math.max(since, boundary.startedAt);
        boundary.excludedCommentIds.forEach((id) => excluded.add(id));
      } else {
        // Historical rework cards predate explicit review-attempt boundaries.
        const previous = (await db
          .prepare("SELECT MAX(at) AS at FROM ticket_history WHERE ticket_id=? AND field='fixState'")
          .get(ticket.id)) as { at: number | null };
        since = Math.max(since, previous.at ?? 0);
      }
    }
    const rows = (await db
      .prepare(
        `SELECT p.user_id, c.id AS comment_id FROM ticket_people p
       LEFT JOIN ticket_comments c ON c.ticket_id=p.ticket_id AND c.author_id=p.user_id
         AND c.deleted_at IS NULL AND trim(c.body)<>'' AND c.created_at>=?
       WHERE p.ticket_id=? AND p.role=?`,
      )
      .all(since, ticket.id, role === "assignees" ? "assignee" : role)) as {
      user_id: string;
      comment_id: string | null;
    }[];
    const assigned = new Set(rows.map((row) => row.user_id));
    const confirmed = new Set(
      rows.filter((row) => row.comment_id && !excluded.has(row.comment_id)).map((row) => row.user_id),
    );
    return role === "tester" && ticket.reviewPolicy === "all"
      ? assigned.size > 0 && confirmed.size === assigned.size
      : confirmed.size > 0;
  };
  const linkedComplete: Record<string, boolean> = {};
  for (const requirement of target.requirements)
    if (requirement.kind === "linked_complete") {
      const from = requirement.direction === "out" ? "from_id" : "to_id";
      const to = requirement.direction === "out" ? "to_id" : "from_id";
      const linked = (await db
        .prepare(
          `SELECT t.field_values,t.tags,t.type_id,t.outcome,s.category FROM ticket_links l JOIN tickets t ON t.id=l.${to} JOIN scheme_statuses s ON s.id=t.status_id WHERE l.${from}=? AND l.type_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL`,
        )
        .all(ticket.id, requirement.linkTypeId)) as {
        field_values: string;
        tags: string;
        type_id: string;
        outcome: string | null;
        category: string;
      }[];
      // Select before checking readiness. Two designated candidates are ambiguous
      // even when only one has passed the checks.
      const marker = requirement.singleTagged && foldedTag(requirement.singleTagged);
      const selected = marker
        ? linked.filter((item) => (JSON.parse(item.tags) as string[]).some((tag) => foldedTag(tag) === marker))
        : linked;
      linkedComplete[JSON.stringify(requirement)] =
        (marker ? selected.length === 1 : selected.length >= (requirement.minCount ?? 1)) &&
        selected.every((item) => {
          const values = JSON.parse(item.field_values || "{}") as Record<string, unknown>;
          return (
            (!requirement.targetTypeId || item.type_id === requirement.targetTypeId) &&
            item.category === "done" &&
            (!marker || item.outcome !== null) &&
            item.outcome !== "cancelled" &&
            (requirement.requiredFields ?? []).every((key) => {
              const value = values[key];
              return (
                value !== undefined && value !== null && value !== "" && (!Array.isArray(value) || value.length > 0)
              );
            }) &&
            Object.entries(requirement.fieldsEqual ?? {}).every(
              ([key, value]) => JSON.stringify(values[key] ?? null) === JSON.stringify(value),
            )
          );
        });
    }
  const missing = missingRequirements(target, {
    ...ticket,
    workflowReview: await workflowReview(db, ticket),
    ...(kinds.has("field") ? { documentBindings: await documentBindings(db, ticket.id, ticket.typeId) } : {}),
    workflowChecks: {
      goalOrMilestone: Boolean(goal),
      noBlockingBugs: !blockingBugs || blockingBugs.length === 0,
      bugReportComplete: kinds.has("bug_report") && (await hasCompleteBugReport(ticket)),
      comments: { assignees: await hasComment("assignees"), tester: await hasComment("tester") },
      linkedComplete,
    },
  });
  if (!missing.length) return;
  const masked =
    prepared?.masked ??
    (viewer ? [...(await access.maskedFields((await access.evaluate(viewer, ticket.id)).profiles))] : ticket.masked);
  const blockerAccess =
    viewer && blockingBugs
      ? await access.evaluateMany(
          viewer,
          blockingBugs.map(({ id }) => id),
        )
      : null;
  const blockerKeys = blockingBugs
    ? blockingBugs
        .filter(({ id }) => blockerAccess?.get(id)?.level !== "none" && blockerAccess?.has(id))
        .map(({ key }) => key)
    : [];
  const blockerText = blockingBugs
    ? `Resolve blocking bugs: ${blockerKeys.join(", ")}${blockingBugs.length > blockerKeys.length ? ` (${blockingBugs.length - blockerKeys.length} unavailable)` : ""}`
    : "";
  const fields = new Map(
    (
      (await db
        .prepare(
          "SELECT f.key, f.name FROM ticket_type_fields tf JOIN ticket_fields f ON f.id = tf.field_id WHERE tf.type_id = ?",
        )
        .all(ticket.typeId)) as { key: string; name: string }[]
    ).map((field) => [field.key, field.name]),
  );
  throw new AppError(
    422,
    "transition_blocked",
    blockingBugs && blockingBugs.length ? blockerText : `To move to "${target.name}", fill in what the status requires`,
    missing
      .map((requirement) => ({
        field:
          requirement.kind === "field"
            ? `values.${requirement.fieldKey}`
            : requirement.kind === "people"
              ? `people.${requirement.role}`
              : requirement.kind === "comment"
                ? `comment.${requirement.role}`
                : requirement.kind,
        message:
          requirement.kind === "field"
            ? `${REQUIREMENT_TEXT.field}: ${fields.get(requirement.fieldKey) ?? requirement.fieldKey}`
            : requirement.kind === "no_blocking_bugs"
              ? blockerText
              : requirement.kind === "people"
                ? `${REQUIREMENT_TEXT.people}: ${requirement.role}`
                : REQUIREMENT_TEXT[requirement.kind],
      }))
      .map((problem) =>
        requirementMasked(problem.field, masked)
          ? { field: "hidden", message: "A required field is hidden by your access profile" }
          : problem,
      )
      .filter(
        (problem, index, list) =>
          problem.field !== "hidden" || index === list.findIndex((item) => item.field === "hidden"),
      ),
  );
}
