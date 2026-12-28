import { dispatchScheduledEvent } from "./scheduled-events.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { folded as tagKey } from "../tags/service.js";
import { PRIORITIES, type Priority } from "@yourtask/contracts";
import { notifier, type NotifyEvent } from "../notifications/service.js";
import { visibleSql } from "../directory/common.js";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { orm } from "../db/index.js";
import { users } from "../db/schema.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService, forbidden } from "../access/service.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { AppError } from "../errors.js";
import type { TicketService, TicketRow } from "../tickets/service.js";
import { createCommentService } from "../tickets/comment-service.js";
import type { HistoryActor } from "../tickets/history.js";
import { historyService } from "../tickets/history.js";
import { recordSecurityEvent } from "../security/audit.js";

export type Action =
  | { kind: "comment"; body: string }
  | { kind: "assign"; assigneeId: string }
  | { kind: "priority"; priority: string }
  | { kind: "add_tag" | "remove_tag"; tag: string }
  | { kind: "unassign" }
  | { kind: "watch"; userId: string };

export interface RuleInput {
  name: string;
  enabled: boolean;
  event: "ticket_created" | "status_changed";
  conditions: {
    typeId?: string;
    statusId?: string;
    priority?: string;
    tag?: string;
    match?: "all" | "any" | "none";
    unassigned?: boolean;
  };
  action: Action;
  additionalActions?: Action[];
}
interface RuleRow {
  id: string;
  space_id: string;
  name: string;
  enabled: number;
  event: RuleInput["event"];
  conditions: string;
  action: string;
  author_id: string;
  author_name: string;
  created_at: number;
  updated_at: number;
}
const select = "SELECT r.*, u.name AS author_name FROM automation_rules r JOIN users u ON u.id = r.author_id";
const active = new AsyncLocalStorage<Database>();
const invalid = (message: string): never => {
  throw new AppError(400, "validation_failed", message);
};
const present = (value: unknown) => typeof value === "string" && value.trim().length > 0;
function validate(input: RuleInput) {
  if (
    !input ||
    !present(input.name) ||
    input.name.length > 120 ||
    typeof input.enabled !== "boolean" ||
    !["ticket_created", "status_changed"].includes(input.event)
  )
    invalid("Invalid rule name, state or event");
  if (!input.conditions || typeof input.conditions !== "object" || Array.isArray(input.conditions))
    invalid("Invalid conditions");
  for (const [key, value] of Object.entries(input.conditions)) {
    if (key === "match") {
      if (typeof value !== "string" || !["all", "any", "none"].includes(value)) invalid("Invalid condition match");
    } else if (key === "unassigned") {
      if (typeof value !== "boolean") invalid("Invalid unassigned condition");
    } else if (
      !["typeId", "statusId", "priority", "tag"].includes(key) ||
      !present(value) ||
      String(value).length > 120
    )
      invalid("Invalid condition");
  }
  if (input.conditions.priority && !PRIORITIES.includes(input.conditions.priority as Priority))
    invalid("Invalid priority");
  if (
    input.additionalActions !== undefined &&
    (!Array.isArray(input.additionalActions) || input.additionalActions.length > 7)
  )
    invalid("Use at most eight actions");
  for (const action of [input.action, ...(input.additionalActions ?? [])]) validateAction(action);
}
function validateAction(action: Action) {
  if (!action || typeof action !== "object" || Array.isArray(action)) invalid("Choose an action");
  const fields: Record<string, string[]> = {
    comment: ["body"],
    assign: ["assigneeId"],
    priority: ["priority"],
    add_tag: ["tag"],
    remove_tag: ["tag"],
    unassign: [],
    watch: ["userId"],
  };
  const required = fields[action.kind] ?? invalid("Invalid action");
  if (Object.keys(action).some((key) => key !== "kind" && !required.includes(key))) invalid("Invalid action");
  for (const key of required) {
    const value = (action as unknown as Record<string, unknown>)[key];
    if (!present(value) || String(value).length > (key === "body" ? 50000 : 120)) invalid("Invalid action value");
  }
  if (action.kind === "priority" && !PRIORITIES.includes(action.priority as Priority)) invalid("Invalid priority");
}
function parseActions(value: string): Pick<RuleInput, "action" | "additionalActions"> {
  const { additionalActions, ...action } = JSON.parse(value) as Action & { additionalActions?: Action[] };
  return { action: action as Action, ...(additionalActions?.length ? { additionalActions } : {}) };
}
const serializeActions = (input: RuleInput) =>
  JSON.stringify({
    ...input.action,
    ...(input.additionalActions?.length ? { additionalActions: input.additionalActions } : {}),
  });
const project = (row: RuleRow) => ({
  id: row.id,
  name: row.name,
  enabled: row.enabled === 1,
  event: row.event,
  conditions: JSON.parse(row.conditions) as RuleInput["conditions"],
  ...parseActions(row.action),
  authorId: row.author_id,
  authorName: row.author_name,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
export async function requireAutomationAdmin(db: Database, viewer: UserRow, spaceId: string) {
  await requireVisibleSpace(db, viewer, spaceId);
  if (viewer.deactivatedAt || !(await accessService(db).spaceRights(viewer, spaceId)).has("automation"))
    throw forbidden("automation");
}
export function automationService(db: Database) {
  async function find(spaceId: string, id: string) {
    const row = (await db.prepare(`${select} WHERE r.space_id = ? AND r.id = ?`).get(spaceId, id)) as
      | RuleRow
      | undefined;
    if (!row) throw new AppError(404, "not_found", "Automation rule not found");
    return row;
  }
  return {
    async list(viewer: UserRow, spaceId: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      return (
        (await db.prepare(`${select} WHERE r.space_id = ? ORDER BY r.created_at, r.id`).all(spaceId)) as RuleRow[]
      ).map(project);
    },
    async save(viewer: UserRow, spaceId: string, input: RuleInput, id?: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      validate(input);
      if (id) await find(spaceId, id);
      if (
        input.conditions.typeId &&
        !(await db.prepare("SELECT id FROM ticket_types WHERE id = ?").get(input.conditions.typeId))
      )
        invalid("Unknown ticket type");
      if (
        input.conditions.statusId &&
        !(await db.prepare("SELECT id FROM scheme_statuses WHERE id = ?").get(input.conditions.statusId))
      )
        invalid("Unknown status");
      for (const action of [input.action, ...(input.additionalActions ?? [])]) {
        const userId = action.kind === "assign" ? action.assigneeId : action.kind === "watch" ? action.userId : null;
        if (userId && !(await db.prepare("SELECT id FROM users WHERE id = ? AND deactivated_at IS NULL").get(userId)))
          invalid("Action target is unavailable");
      }
      const key = id ?? randomUUID();
      const now = Date.now();
      await db.transaction(async () => {
        if (id)
          await db
            .prepare(
              "UPDATE automation_rules SET name=?, enabled=?, event=?, conditions=?, action=?, author_id=?, updated_at=? WHERE id=? AND space_id=?",
            )
            .run(
              input.name.trim(),
              Number(input.enabled),
              input.event,
              JSON.stringify(input.conditions),
              serializeActions(input),
              viewer.id,
              now,
              key,
              spaceId,
            );
        else
          await db
            .prepare(
              "INSERT INTO automation_rules (id, space_id, name, enabled, event, conditions, action, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              key,
              spaceId,
              input.name.trim(),
              Number(input.enabled),
              input.event,
              JSON.stringify(input.conditions),
              serializeActions(input),
              viewer.id,
              now,
              now,
            );
        await recordSecurityEvent(db, viewer, id ? "automation.updated" : "automation.created", {
          ruleId: key,
          spaceId,
          enabled: input.enabled,
        });
      })();
      return project(await find(spaceId, key));
    },
    async runs(viewer: UserRow, spaceId: string, id: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      await find(spaceId, id);
      const rows = (await db
        .prepare(
          `SELECT r.id, t.id AS "ticketId", t.key AS "ticketKey", r.actor_id AS "actorId", u.name AS "actorName", r.at, r.result, r.detail
          FROM automation_runs r JOIN users u ON u.id = r.actor_id
          LEFT JOIN tickets t ON t.id=r.ticket_id AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
          WHERE r.rule_id = ? ORDER BY r.at DESC, r.id DESC LIMIT 50`,
        )
        .all(id)) as {
        id: string;
        ticketId: string | null;
        ticketKey: string | null;
        actorId: string;
        actorName: string;
        at: number;
        result: string;
        detail: string;
      }[];
      const rights = await accessService(db).evaluateMany(viewer, [
        ...new Set(rows.flatMap((r) => (r.ticketId ? [r.ticketId] : []))),
      ]);
      return rows.map(({ ticketId, ticketKey, ...row }) => ({
        ...row,
        ticketKey: ticketId && rights.get(ticketId)?.level === "full" ? ticketKey : null,
      }));
    },
  };
}
/** Prevent recursive rules inside this event, independently of other requests. */
export async function runAutomations(
  db: Database,
  keyPrefix: string,
  ticketId: string,
  event: RuleInput["event"],
  eventId: string,
  createTickets: (source?: Pick<HistoryActor, "source" | "detail">) => TicketService,
) {
  if (active.getStore() === db) return;
  return active.run(db, async () => {
    await dispatchScheduledEvent(db, ticketId, event, eventId);
    // Conditions see the same event state even if an earlier rule edits the
    // ticket. Spaces without matching rules read no ticket body or assignees.
    const rules = (await db
      .prepare(
        `SELECT r.*, u.name AS author_name, t.type_id, t.status_id, t.priority, t.tags,
                CASE WHEN EXISTS (SELECT 1 FROM ticket_people p WHERE p.ticket_id = t.id AND p.role = 'assignee')
                  THEN 0 ELSE 1 END AS unassigned
           FROM tickets t JOIN automation_rules r ON r.space_id = t.space_id JOIN users u ON u.id = r.author_id
          WHERE t.id = ? AND t.deleted_at IS NULL AND r.enabled = 1 AND r.event = ?
          ORDER BY r.created_at, r.id`,
      )
      .all(ticketId, event)) as (RuleRow &
      Pick<TicketRow, "type_id" | "status_id" | "priority" | "tags"> & {
        unassigned: number;
      })[];
    for (const rule of rules) {
      const notifications: NotifyEvent[] = [];
      await db.transaction(async () => {
        const conditions = JSON.parse(rule.conditions) as RuleInput["conditions"];
        const matches: boolean[] = [];
        if (conditions.typeId) matches.push(conditions.typeId === rule.type_id);
        if (conditions.statusId) matches.push(conditions.statusId === rule.status_id);
        if (conditions.priority) matches.push(conditions.priority === rule.priority);
        if (conditions.tag)
          matches.push((JSON.parse(rule.tags) as string[]).map(tagKey).includes(tagKey(conditions.tag)));
        if (conditions.unassigned !== undefined) matches.push(conditions.unassigned === (rule.unassigned === 1));
        const mode = conditions.match ?? "all";
        if (
          matches.length &&
          !(mode === "any" ? matches.some(Boolean) : mode === "none" ? !matches.some(Boolean) : matches.every(Boolean))
        )
          return;
        const id = randomUUID();
        const claim = await db
          .prepare(
            "INSERT INTO automation_runs (id, rule_id, ticket_id, event_id, actor_id, at, result, detail) VALUES (?, ?, ?, ?, ?, ?, 'running', '') ON CONFLICT(rule_id, event_id) DO NOTHING",
          )
          .run(id, rule.id, ticketId, eventId, rule.author_id, Date.now());
        if (!claim.changes) return;
        let result = "applied";
        let detail = "";
        try {
          // A savepoint rolls back partial action effects while retaining the failure log.
          await notifier(db).enter(
            notifications,
            async () =>
              await db.transaction(async () => {
                const author = await orm(db).select().from(users).where(eq(users.id, rule.author_id)).get();
                if (!author || author.deactivatedAt) throw new AppError(403, "forbidden", "Rule author is unavailable");
                await requireAutomationAdmin(db, author, rule.space_id);
                const { action, additionalActions = [] } = parseActions(rule.action);
                const actions = [action, ...additionalActions];
                const tickets = createTickets({ source: "rule", detail: `${rule.name} (${rule.id})` });
                let applied = 0;
                for (const step of actions) {
                  validateAction(step);
                  const current = await tickets.get(author, ticketId);
                  const update = async (patch: Omit<Parameters<typeof tickets.update>[2], "version">) =>
                    await tickets.update(author, ticketId, { ...patch, version: current.version });
                  switch (step.kind) {
                    case "comment":
                      await createCommentService(db, keyPrefix, createTickets()).create(author, ticketId, step.body);
                      break;
                    case "assign":
                      if (current.people.assignees.length === 1 && current.people.assignees[0]?.id === step.assigneeId)
                        continue;
                      await update({ people: { assigneeIds: [step.assigneeId] } });
                      break;
                    case "unassign":
                      if (!current.people.assignees.length) continue;
                      await update({ people: { assigneeIds: [] } });
                      break;
                    case "watch":
                      if (current.people.watchers.some((person) => person.id === step.userId)) continue;
                      await update({
                        people: { watcherIds: [...current.people.watchers.map((person) => person.id), step.userId] },
                      });
                      break;
                    case "priority":
                      if (current.priority === step.priority) continue;
                      await update({ priority: step.priority as Priority });
                      break;
                    case "add_tag":
                      if (current.tags.some((tag) => tagKey(tag) === tagKey(step.tag))) continue;
                      await update({ tags: [...current.tags, step.tag] });
                      break;
                    case "remove_tag":
                      if (!current.tags.some((tag) => tagKey(tag) === tagKey(step.tag))) continue;
                      await update({ tags: current.tags.filter((tag) => tagKey(tag) !== tagKey(step.tag)) });
                      break;
                  }
                  applied++;
                }
                if (!applied) {
                  result = "skipped";
                  detail =
                    actions.length === 1 && action.kind === "assign" ? "Already assigned" : "No changes required";
                  return;
                }
                await historyService(db).record(
                  ticketId,
                  { id: author.id, name: author.name, source: "rule", detail: `${rule.name} (${rule.id})` },
                  [
                    {
                      field: "automation",
                      from: null,
                      to: {
                        raw: id,
                        text:
                          actions.length > 1
                            ? "Actions applied by rule"
                            : action.kind === "comment"
                              ? "Comment added by rule"
                              : action.kind === "assign"
                                ? "Assignee set by rule"
                                : "Ticket updated by rule",
                      },
                    },
                  ],
                );
              })(),
          );
        } catch (error) {
          notifications.length = 0;
          result = "failed";
          detail = error instanceof AppError ? error.code : "internal_error";
        }
        await db.prepare("UPDATE automation_runs SET result = ?, detail = ? WHERE id = ?").run(result, detail, id);
      })();
      for (const notification of notifications) await notifier(db).publish(notification);
    }
  });
}

/** Scheduled mutations form one rule execution; prevent recursive event-rule execution inside it. */
export function inAutomationContext<T>(db: Database, run: () => T): T {
  return active.run(db, run);
}
