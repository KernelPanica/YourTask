import { visibleSql } from "../directory/common.js";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { orm } from "../db/index.js";
import { users } from "../db/schema.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { requireVisibleSpace } from "../spaces/routes.js";
import { AppError } from "../errors.js";
import { ticketService, type TicketRow } from "../tickets/service.js";
import { commentService } from "../tickets/comments.js";
import { historyService } from "../tickets/history.js";
import { recordSecurityEvent } from "../security/audit.js";

export interface RuleInput {
  name: string;
  enabled: boolean;
  event: "ticket_created" | "status_changed";
  conditions: { typeId?: string; statusId?: string; priority?: string; tag?: string };
  action: { kind: "comment"; body: string } | { kind: "assign"; assigneeId: string };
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
const active = new WeakSet<Database>();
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
    if (!["typeId", "statusId", "priority", "tag"].includes(key) || !present(value) || String(value).length > 120)
      invalid("Invalid condition");
  }
  if (input.conditions.priority && !["highest", "high", "normal", "low", "lowest"].includes(input.conditions.priority))
    invalid("Invalid priority");
  if (!input.action || !["comment", "assign"].includes(input.action.kind)) invalid("Choose an action");
  if (input.action.kind === "comment" && (!present(input.action.body) || input.action.body.length > 50000))
    invalid("Write a comment");
  if (input.action.kind === "assign" && (!present(input.action.assigneeId) || input.action.assigneeId.length > 120))
    invalid("Choose an assignee");
}
const project = (row: RuleRow) => ({
  id: row.id,
  name: row.name,
  enabled: row.enabled === 1,
  event: row.event,
  conditions: JSON.parse(row.conditions) as RuleInput["conditions"],
  action: JSON.parse(row.action) as RuleInput["action"],
  authorId: row.author_id,
  authorName: row.author_name,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
export function requireAutomationAdmin(db: Database, viewer: UserRow, spaceId: string) {
  requireVisibleSpace(db, viewer, spaceId);
  if (viewer.deactivatedAt || !accessService(db).spaceRights(viewer, spaceId).has("configure"))
    throw new AppError(403, "forbidden", "Space configuration permission is required");
}
export function automationService(db: Database) {
  function find(spaceId: string, id: string) {
    const row = db.prepare(`${select} WHERE r.space_id = ? AND r.id = ?`).get(spaceId, id) as RuleRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Automation rule not found");
    return row;
  }
  return {
    list(viewer: UserRow, spaceId: string) {
      requireAutomationAdmin(db, viewer, spaceId);
      return (db.prepare(`${select} WHERE r.space_id = ? ORDER BY r.created_at, r.id`).all(spaceId) as RuleRow[]).map(
        project,
      );
    },
    save(viewer: UserRow, spaceId: string, input: RuleInput, id?: string) {
      if (viewer.lensProfileId)
        throw new AppError(403, "view_as_read_only", "Leave View as to change automation rules");
      requireAutomationAdmin(db, viewer, spaceId);
      validate(input);
      if (id) find(spaceId, id);
      if (
        input.conditions.typeId &&
        !db.prepare("SELECT id FROM ticket_types WHERE id = ?").get(input.conditions.typeId)
      )
        invalid("Unknown ticket type");
      if (
        input.conditions.statusId &&
        !db.prepare("SELECT id FROM scheme_statuses WHERE id = ?").get(input.conditions.statusId)
      )
        invalid("Unknown status");
      if (
        input.action.kind === "assign" &&
        !db.prepare("SELECT id FROM users WHERE id = ? AND deactivated_at IS NULL").get(input.action.assigneeId)
      )
        invalid("Assignee is unavailable");
      const key = id ?? randomUUID();
      const now = Date.now();
      db.transaction(() => {
        if (id)
          db.prepare(
            "UPDATE automation_rules SET name=?, enabled=?, event=?, conditions=?, action=?, author_id=?, updated_at=? WHERE id=? AND space_id=?",
          ).run(
            input.name.trim(),
            Number(input.enabled),
            input.event,
            JSON.stringify(input.conditions),
            JSON.stringify(input.action),
            viewer.id,
            now,
            key,
            spaceId,
          );
        else
          db.prepare(
            "INSERT INTO automation_rules (id, space_id, name, enabled, event, conditions, action, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          ).run(
            key,
            spaceId,
            input.name.trim(),
            Number(input.enabled),
            input.event,
            JSON.stringify(input.conditions),
            JSON.stringify(input.action),
            viewer.id,
            now,
            now,
          );
        recordSecurityEvent(db, viewer, id ? "automation.updated" : "automation.created", {
          ruleId: key,
          spaceId,
          enabled: input.enabled,
        });
      })();
      return project(find(spaceId, key));
    },
    runs(viewer: UserRow, spaceId: string, id: string) {
      requireAutomationAdmin(db, viewer, spaceId);
      find(spaceId, id);
      const rows = db
        .prepare(
          `SELECT r.id, t.id AS "ticketId", t.key AS "ticketKey", r.actor_id AS "actorId", u.name AS "actorName", r.at, r.result, r.detail
          FROM automation_runs r JOIN users u ON u.id = r.actor_id
          LEFT JOIN tickets t ON t.id=r.ticket_id AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
          WHERE r.rule_id = ? ORDER BY r.at DESC, r.id DESC LIMIT 50`,
        )
        .all(id) as {
        id: string;
        ticketId: string | null;
        ticketKey: string | null;
        actorId: string;
        actorName: string;
        at: number;
        result: string;
        detail: string;
      }[];
      const rights = accessService(db).evaluateMany(viewer, [
        ...new Set(rows.flatMap((r) => (r.ticketId ? [r.ticketId] : []))),
      ]);
      return rows.map(({ ticketId, ticketKey, ...row }) => ({
        ...row,
        ticketKey: ticketId && rights.get(ticketId)?.level === "full" ? ticketKey : null,
      }));
    },
  };
}
/** Synchronous, transactional event handling; claims and effects commit together. */
export function runAutomations(
  db: Database,
  keyPrefix: string,
  ticketId: string,
  event: RuleInput["event"],
  eventId: string,
) {
  if (active.has(db)) return;
  active.add(db);
  try {
    const ticket = db.prepare("SELECT * FROM tickets WHERE id = ? AND deleted_at IS NULL").get(ticketId) as
      | TicketRow
      | undefined;
    if (!ticket) return;
    const rules = db
      .prepare(`${select} WHERE r.space_id = ? AND r.enabled = 1 AND r.event = ? ORDER BY r.created_at, r.id`)
      .all(ticket.space_id, event) as RuleRow[];
    for (const rule of rules)
      db.transaction(() => {
        const conditions = JSON.parse(rule.conditions) as RuleInput["conditions"];
        if (
          (conditions.typeId && conditions.typeId !== ticket.type_id) ||
          (conditions.statusId && conditions.statusId !== ticket.status_id) ||
          (conditions.priority && conditions.priority !== ticket.priority) ||
          (conditions.tag && !(JSON.parse(ticket.tags) as string[]).includes(conditions.tag))
        )
          return;
        const id = randomUUID();
        const claim = db
          .prepare(
            "INSERT INTO automation_runs (id, rule_id, ticket_id, event_id, actor_id, at, result, detail) VALUES (?, ?, ?, ?, ?, ?, 'running', '') ON CONFLICT(rule_id, event_id) DO NOTHING",
          )
          .run(id, rule.id, ticketId, eventId, rule.author_id, Date.now());
        if (!claim.changes) return;
        let result = "applied";
        let detail = "";
        try {
          // A savepoint rolls back partial action effects while retaining the failure log.
          db.transaction(() => {
            const author = orm(db).select().from(users).where(eq(users.id, rule.author_id)).get();
            if (!author || author.deactivatedAt) throw new AppError(403, "forbidden", "Rule author is unavailable");
            requireAutomationAdmin(db, author, ticket.space_id);
            const action = JSON.parse(rule.action) as RuleInput["action"];
            const tickets = ticketService(db, keyPrefix, { source: "rule", detail: `${rule.name} (${rule.id})` });
            const current = tickets.get(author, ticketId);
            if (action.kind === "comment") commentService(db, keyPrefix).create(author, ticketId, action.body);
            else {
              if (current.people.assignees.some((person) => person.id === action.assigneeId)) {
                result = "skipped";
                detail = "Already assigned";
                return;
              }
              tickets.update(author, ticketId, {
                version: current.version,
                people: { assigneeIds: [action.assigneeId] },
              });
            }
            historyService(db).record(
              ticketId,
              { id: author.id, name: author.name, source: "rule", detail: `${rule.name} (${rule.id})` },
              [
                {
                  field: "automation",
                  from: null,
                  to: { raw: id, text: action.kind === "comment" ? "Comment added by rule" : "Assignee set by rule" },
                },
              ],
            );
          })();
        } catch (error) {
          result = "failed";
          detail = error instanceof AppError ? error.code : "internal_error";
        }
        db.prepare("UPDATE automation_runs SET result = ?, detail = ? WHERE id = ?").run(result, detail, id);
      })();
  } finally {
    active.delete(db);
  }
}
