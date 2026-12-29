import { workflowReview } from "./workflow-bindings.js";
import {
  reviewTarget,
  type EntryRequirement,
  type FieldValue,
  type Ticket,
  type WorkflowStatus,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { json } from "../ticket-types/common.js";

export interface RuleRow {
  id: string;
  type_id: string;
  space_key: string;
  name: string;
  conditions_json: string;
  status_ids: string;
  requirements_json: string;
  version: number;
}
export interface ConditionalRule {
  id: string;
  name: string;
  tagsAll: string[];
  fieldsEqual: Record<string, FieldValue>;
  statusIds: string[];
  requirements: EntryRequirement[];
  version: number;
}
export function toRule(row: RuleRow): ConditionalRule {
  return {
    id: row.id,
    name: row.name,
    ...json<{ tagsAll: string[]; fieldsEqual: Record<string, FieldValue> }>(row.conditions_json, {
      tagsAll: [],
      fieldsEqual: {},
    }),
    statusIds: json(row.status_ids, []),
    requirements: json(row.requirements_json, []),
    version: row.version,
  };
}
type RuleSubject = Pick<Ticket, "id" | "typeId" | "spaceId" | "tags" | "values">;
export const foldedTag = (tag: string) => tag.trim().normalize("NFKC").toLocaleLowerCase("ru");
const applies = (rule: ConditionalRule, ticket: RuleSubject) =>
  rule.tagsAll.every((tag) => ticket.tags.some((item) => foldedTag(item) === foldedTag(tag))) &&
  Object.entries(rule.fieldsEqual).every(
    ([key, value]) => JSON.stringify(ticket.values[key] ?? null) === JSON.stringify(value),
  );
export async function activateConditionalRules(db: Database, ticket: RuleSubject) {
  const rows = (await db
    .prepare("SELECT * FROM conditional_workflow_rules WHERE type_id=? AND space_key IN ('',?)")
    .all(ticket.typeId, ticket.spaceId)) as RuleRow[];
  for (const row of rows)
    if (applies(toRule(row), ticket))
      await db
        .prepare(
          "INSERT INTO ticket_workflow_activations(ticket_id,rule_id,activated_at) VALUES(?,?,?) ON CONFLICT(ticket_id,rule_id) DO NOTHING",
        )
        .run(ticket.id, row.id, Date.now());
}
export async function conditionalTarget(
  db: Database,
  target: WorkflowStatus,
  ticket: Ticket,
  inherited?: EntryRequirement[],
): Promise<WorkflowStatus> {
  return (await conditionalTargets(db, ticket))(target, inherited);
}

/** Reuse the same rule set when showing several possible destinations for one card. */
export async function conditionalTargets(db: Database, ticket: Ticket) {
  const rows = (await db
    .prepare(
      "SELECT r.* FROM conditional_workflow_rules r WHERE (r.type_id=? AND r.space_key IN ('',?)) OR EXISTS (SELECT 1 FROM ticket_workflow_activations a WHERE a.rule_id=r.id AND a.ticket_id=?)",
    )
    .all(ticket.typeId, ticket.spaceId, ticket.id)) as RuleRow[];
  const review = await workflowReview(db, ticket);
  const activations = rows.length
    ? ((await db.prepare("SELECT rule_id FROM ticket_workflow_activations WHERE ticket_id=?").all(ticket.id)) as {
        rule_id: string;
      }[])
    : [];
  const active = new Set(activations.map((item) => item.rule_id));
  const configuredIds = [...new Set(rows.flatMap((row) => json<string[]>(row.status_ids, [])))];
  const configuredStatuses = configuredIds.length
    ? ((await db
        .prepare(`SELECT id,name,category FROM scheme_statuses WHERE id IN (${configuredIds.map(() => "?").join(",")})`)
        .all(...configuredIds)) as { id: string; name: string; category: string }[])
    : [];
  const configured = rows.map(toRule).filter((rule) => active.has(rule.id) || applies(rule, ticket));
  return (target: WorkflowStatus, inherited: EntryRequirement[] = []): WorkflowStatus => {
    const base = reviewTarget(target, review);
    if (!configured.length && !inherited.length) return base;
    const requirements = configured
      .filter(
        (rule) =>
          rule.statusIds.includes(target.id) ||
          configuredStatuses.some(
            (status) =>
              rule.statusIds.includes(status.id) &&
              ((status.name === target.name && status.category === target.category) ||
                (active.has(rule.id) && status.category === "done" && target.category === "done")),
          ),
      )
      .flatMap((rule) => rule.requirements);
    return {
      ...target,
      requirements: [...base.requirements, ...inherited, ...requirements].filter(
        (item, index, list) => list.findIndex((other) => JSON.stringify(other) === JSON.stringify(item)) === index,
      ),
    };
  };
}
