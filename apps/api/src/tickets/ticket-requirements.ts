import { missingRequirements, type EntryRequirement, type Ticket, type WorkflowStatus } from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonExtract } from "../db/product-sql.js";
import { AppError } from "../errors.js";
import { type TicketRow } from "./ticket-row.js";

const REQUIREMENT_TEXT: Record<EntryRequirement["kind"], string> = {
  field: "fill in the field",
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
) {
  async function hasCompleteBugReport(ticket: Ticket) {
    if (await db.prepare("SELECT 1 FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL").get(ticket.id)) {
      return true;
    }
    const sections = bugReportSections(ticket.description);
    const completed = (ru: string, en: string) => sections.get(ru) || sections.get(en);
    if (
      !completed("краткое описание", "summary") ||
      !completed("шаги воспроизведения", "steps to reproduce") ||
      !completed("ожидаемый результат", "expected result") ||
      !completed("фактический результат", "actual result")
    )
      return false;
    const materials = completed("материалы", "materials");
    if (
      (!materials || materials === "Скриншоты, видео, логи, сборка.") &&
      !(await db.prepare("SELECT 1 FROM attachments WHERE ticket_id = ? LIMIT 1").get(ticket.id))
    )
      return false;
    return Boolean(
      await db
        .prepare(
          `SELECT 1 FROM ticket_links l JOIN link_types lt ON lt.id = l.type_id
       JOIN tickets feature ON feature.id = l.from_id
       WHERE l.to_id = ? AND lt.key = 'causes' AND feature.deleted_at IS NULL LIMIT 1`,
        )
        .get(ticket.id),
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
     WHERE c.descendant_id = ? AND c.depth > 0 AND ty.key = 'goal' AND t.deleted_at IS NULL LIMIT 1`,
      )
      .get(ticket.id));
  const blockingBugs =
    kinds.has("no_blocking_bugs") &&
    ((await db
      .prepare(
        `SELECT b.id, b.key FROM ticket_links l JOIN link_types lt ON lt.id = l.type_id
     JOIN tickets b ON b.id = l.to_id JOIN ticket_types ty ON ty.id = b.type_id
     JOIN scheme_statuses s ON s.id = b.status_id
     WHERE l.from_id = ? AND lt.key = 'causes' AND ty.key = 'bug' AND b.deleted_at IS NULL
     AND s.category <> 'done'
     AND (${jsonExtract(db)}(b.field_values, '$.bug_decision') IS NULL OR ${jsonExtract(db)}(b.field_values, '$.bug_decision') = 'field-bug-decision-before')
     `,
      )
      .all(ticket.id)) as { id: string; key: string }[] | false);
  const hasComment = async (role: "assignees" | "tester") =>
    target.requirements.some(
      (requirement) =>
        requirement.kind === "comment" &&
        requirement.role === role &&
        (!requirement.outcome || requirement.outcome === ticket.outcome),
    ) &&
    Boolean(
      await db
        .prepare(
          `SELECT 1 FROM ticket_comments c JOIN ticket_people p ON p.user_id = c.author_id AND p.ticket_id = c.ticket_id
     WHERE c.ticket_id = ? AND p.role = ? AND c.deleted_at IS NULL AND trim(c.body) <> '' AND c.created_at >= ? LIMIT 1`,
        )
        .get(ticket.id, role === "assignees" ? "assignee" : role, (await byId(ticket.id)).status_changed_at),
    );
  const currentStatusName = (
    (await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(ticket.statusId)) as { name: string }
  ).name;
  const typeKey = (
    (await db.prepare("SELECT key FROM ticket_types WHERE id = ?").get(ticket.typeId)) as { key: string }
  ).key;
  const skipTest =
    target.category === "done" &&
    typeKey === "story" &&
    currentStatusName === "Creation Done" &&
    ticket.values.test_required !== "field-test-required-yes";
  const validationTarget = skipTest
    ? {
        ...target,
        requirements: target.requirements.filter(
          (requirement) => requirement.kind !== "comment" || requirement.role !== "tester",
        ),
      }
    : target;
  const missing = missingRequirements(validationTarget, {
    ...ticket,
    workflowChecks: {
      goalOrMilestone: Boolean(goal),
      noBlockingBugs: !blockingBugs || blockingBugs.length === 0,
      bugReportComplete: kinds.has("bug_report") && (await hasCompleteBugReport(ticket)),
      comments: { assignees: await hasComment("assignees"), tester: await hasComment("tester") },
    },
  });
  if (!missing.length) return;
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
    missing.map((requirement) => ({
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
    })),
  );
}
