import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ScheduledRuleInput, Ticket } from "@yourtask/contracts";
import { users } from "../db/schema.js";
import { orm, type Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { ticketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";
import { notifier, type NotifyEvent } from "../notifications/service.js";
import { requireAutomationAdmin, inAutomationContext } from "./service.js";
import { localScheduleTime, shiftCalendarDate } from "./schedule-time.js";
const TRANSITION_RETRY_MS = 5 * 60_000;
type PlannedItem = { key: string; id: string; version: number; period?: string };
type RuleRow = {
  id: string;
  space_id: string;
  name: string;
  enabled: number;
  version: number;
  config: string;
  author_id: string;
  updated_at: number;
};
const invalid = (detail: string): never => {
  throw new AppError(400, "validation_failed", detail);
};
function ruleDate(card: Ticket, field: string): string | null {
  if (card.masked.includes(field)) return null;
  const value = field === "endDate" ? card.endDate : field === "startDate" ? card.startDate : card.values[field];
  const raw =
    typeof value === "string" ? value : typeof value === "object" && value && "raw" in value ? value.raw : null;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null;
}
export function validateSchedule(input: ScheduledRuleInput) {
  if (
    !input ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 120 ||
    typeof input.enabled !== "boolean" ||
    typeof input.query !== "string" ||
    input.query.length > 4000
  )
    invalid("Invalid rule name, state or query");
  const s = input.schedule;
  if (
    !s ||
    typeof s.timezone !== "string" ||
    !s.timezone ||
    !["daily", "weekly", "date_field", "event"].includes(s.kind) ||
    !Number.isInteger(s.hour) ||
    s.hour < 0 ||
    s.hour > 23 ||
    !Number.isInteger(s.minute) ||
    s.minute < 0 ||
    s.minute > 59
  )
    invalid("Invalid schedule");
  try {
    new Intl.DateTimeFormat("en", { timeZone: s.timezone }).format();
  } catch {
    invalid("Choose an IANA timezone");
  }
  if (s.kind === "weekly" && (!Number.isInteger(s.weekday) || s.weekday! < 1 || s.weekday! > 7))
    invalid("Choose an ISO weekday 1–7");
  if (
    s.kind === "date_field" &&
    (!s.dateField ||
      !/^[a-zA-Z][a-zA-Z0-9_]{0,59}$/.test(s.dateField) ||
      !Number.isInteger(s.offsetDays ?? 0) ||
      Math.abs(s.offsetDays ?? 0) > 3660)
  )
    invalid("Invalid date field or offset");
  if (s.kind === "event" && !["ticket_created", "status_changed"].includes(s.event ?? ""))
    invalid("Choose a supported event");
  const a = input.action;
  if (!a || !["create", "transition"].includes(a.kind)) invalid("Choose an action");
  if (a.kind === "create" && (!a.typeId || !a.templateId || !a.title?.trim() || a.title.length > 500))
    invalid("Creation needs a template, type and title");
  if (a.kind === "transition" && !a.statusId) invalid("Choose a target status");
}
export function scheduledAutomationService(db: Database, keyPrefix: string) {
  let scanCursor = "";
  const tickets = ticketService(db, keyPrefix),
    tql = tqlService(db, tickets);
  async function find(spaceId: string, id: string) {
    const row = (await db.prepare("SELECT * FROM automation_schedules WHERE space_id=? AND id=?").get(spaceId, id)) as
      | RuleRow
      | undefined;
    if (!row) throw new AppError(404, "not_found", "Scheduled rule not found");
    return row;
  }
  const project = (row: RuleRow) => ({
    ...(JSON.parse(row.config) as ScheduledRuleInput),
    id: row.id,
    version: row.version,
    enabled: Boolean(row.enabled),
    authorId: row.author_id,
  });
  async function author(row: RuleRow) {
    const user = await orm(db).select().from(users).where(eq(users.id, row.author_id)).get();
    if (!user || user.deactivatedAt) throw new AppError(403, "forbidden", "Rule author unavailable");
    await requireAutomationAdmin(db, user, row.space_id);
    return user;
  }
  async function plan(
    row: RuleRow,
    now: number,
    event?: { ticketId: string; eventId: string; event: string },
    preview = false,
  ) {
    const actor = await author(row),
      input = JSON.parse(row.config) as ScheduledRuleInput,
      time = localScheduleTime(input.schedule, now);
    const eventRule = input.schedule.kind === "event";
    if (eventRule && (!event || event.event !== input.schedule.event))
      return { actor, input, period: time.period, items: [] as PlannedItem[] };
    const period = eventRule ? `event:${event!.eventId}` : time.period;
    if (
      !preview &&
      !eventRule &&
      (!time.ready || (input.schedule.kind === "weekly" && time.weekday !== input.schedule.weekday))
    )
      return { actor, input, period: time.period, items: [] as PlannedItem[] };
    if (input.action.kind === "create" && !eventRule && input.schedule.kind !== "date_field")
      return { actor, input, period, items: [{ key: "create", id: "", version: 0 }] };
    const parsed = await tql.parse(input.query);
    if (eventRule) {
      const source = await tickets.get(actor, event!.ticketId);
      const condition = {
        kind: "cond" as const,
        field: "key",
        op: "=" as const,
        value: { kind: "string" as const, text: source.key },
      };
      parsed.where = parsed.where ? { kind: "and", items: [parsed.where, condition] } : condition;
    }
    const matched = await tql.match(actor, parsed, {
      spaceId: row.space_id,
      fullOnly: true,
      page: { offset: 0, limit: 501 },
    });
    if (matched.total > 500)
      throw new AppError(422, "validation_failed", "Rule matches more than 500 tickets; narrow its TQL");
    if (input.action.kind === "create" && eventRule) {
      if (!matched.ids.length) return { actor, input, period, items: [] as PlannedItem[] };
      const source = await tickets.get(actor, matched.ids[0]!);
      return { actor, input, period, items: [{ key: source.key, id: source.id, version: source.version }] };
    }
    const items: PlannedItem[] = [];
    for (const id of matched.ids) {
      let periodKey = period;
      const card = await tickets.get(actor, id);
      if (input.action.kind === "transition" && card.statusId === input.action.statusId) continue;
      if (input.schedule.kind === "date_field") {
        const raw = ruleDate(card, input.schedule.dateField!);
        if (!raw || shiftCalendarDate(raw, input.schedule.offsetDays ?? 0) > time.date) continue;
        periodKey = `date:${raw}:${input.schedule.offsetDays ?? 0}`;
      }
      items.push({ key: card.key, id: card.id, version: card.version, period: periodKey });
    }
    return { actor, input, period, items };
  }
  async function mutate(
    row: RuleRow,
    actor: UserRow,
    input: ScheduledRuleInput,
    item: { id: string; version: number },
  ) {
    const canonical = ticketService(db, keyPrefix, { source: "rule", detail: `${row.name} (${row.id})` });
    if (item.id) {
      const source = await canonical.load(actor, item.id);
      const query = await tql.parse(input.query);
      const keyCondition = {
        kind: "cond" as const,
        field: "key",
        op: "=" as const,
        value: { kind: "string" as const, text: source.row.key },
      };
      query.where = query.where ? { kind: "and", items: [query.where, keyCondition] } : keyCondition;
      const visible = await tql.match(actor, query, {
        spaceId: row.space_id,
        fullOnly: true,
        page: { offset: 0, limit: 1 },
      });
      if (!visible.ids.includes(item.id))
        throw new AppError(403, "forbidden", "Rule source no longer matches an accessible selection");
      if (
        input.schedule.kind === "date_field" &&
        !ruleDate(await canonical.get(actor, item.id), input.schedule.dateField!)
      )
        throw new AppError(403, "forbidden", "Rule date field is no longer readable");
      if (source.acc.level !== "full") throw new AppError(403, "forbidden", "Rule source is no longer readable");
      if (source.row.version !== item.version)
        throw new AppError(409, "version_conflict", "Rule source changed during execution");
    }
    if (input.action.kind === "create")
      return canonical.create(actor, {
        spaceId: row.space_id,
        typeId: input.action.typeId,
        templateId: input.action.templateId,
        title: input.action.title,
      });
    return canonical.transition(actor, item.id, {
      version: item.version,
      statusId: input.action.statusId,
      ...(input.action.outcome ? { outcome: input.action.outcome } : {}),
    });
  }
  const service = {
    async list(viewer: UserRow, spaceId: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      return (
        (await db
          .prepare("SELECT * FROM automation_schedules WHERE space_id=? ORDER BY name,id")
          .all(spaceId)) as RuleRow[]
      ).map(project);
    },
    async save(viewer: UserRow, spaceId: string, input: ScheduledRuleInput, id?: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      validateSchedule(input);
      await tql.parse(input.query);
      if (
        input.action.kind === "create" &&
        !["event", "date_field"].includes(input.schedule.kind) &&
        input.query.trim()
      )
        invalid("Creation runs once per period; TQL selection is supported for transition rules");
      if (input.action.kind === "create")
        await tickets.creationTemplate(viewer, input.action.templateId, input.action.typeId);
      const now = Date.now(),
        key = id ?? randomUUID();
      if (id) {
        await find(spaceId, id);
        if (!input.version) invalid("Reviewed rule version required");
        const result = await db
          .prepare(
            "UPDATE automation_schedules SET name=?,enabled=?,config=?,trigger_kind=?,author_id=?,version=version+1,updated_at=? WHERE id=? AND space_id=? AND version=?",
          )
          .run(
            input.name.trim(),
            Number(input.enabled),
            JSON.stringify(input),
            input.schedule.kind,
            viewer.id,
            now,
            id,
            spaceId,
            input.version,
          );
        if (!result.changes) throw new AppError(409, "version_conflict", "Rule changed; reload before saving");
      } else {
        if (input.enabled) invalid("Create schedules disabled, then enable explicitly after preview");
        await db
          .prepare(
            "INSERT INTO automation_schedules(id,space_id,name,config,trigger_kind,author_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
          )
          .run(key, spaceId, input.name.trim(), JSON.stringify(input), input.schedule.kind, viewer.id, now, now);
      }
      return project(await find(spaceId, key));
    },
    async preview(viewer: UserRow, spaceId: string, id: string, now = Date.now(), ticketKey?: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      const row = await find(spaceId, id);
      const config = JSON.parse(row.config) as ScheduledRuleInput;
      let event: { ticketId: string; eventId: string; event: string } | undefined;
      if (config.schedule.kind === "event") {
        if (!ticketKey) invalid("Choose a ticket for event preview");
        const actor = await author(row),
          card = await tickets.get(actor, ticketKey!);
        if (card.spaceId !== row.space_id) invalid("Preview ticket belongs to another space");
        event = { ticketId: card.id, eventId: "preview", event: config.schedule.event! };
      }
      const selected = await plan(row, now, event, true);
      const items = [];
      for (const item of selected.items) {
        let result = "ready",
          detail = "";
        const rollback = {};
        try {
          await inAutomationContext(db, () =>
            notifier(db).enter([], () =>
              db.transaction(async () => {
                await mutate(row, selected.actor, selected.input, item);
                throw rollback;
              })(),
            ),
          );
        } catch (error) {
          if (error !== rollback) {
            result = "blocked";
            detail = error instanceof AppError ? error.code : "internal_error";
          }
        }
        items.push({ key: item.key, result, detail });
      }
      return { ruleVersion: row.version, period: selected.period, items, writes: false };
    },
    async execute(
      row: RuleRow,
      now: number,
      event?: { ticketId: string; eventId: string; event: string },
      manualRetry = false,
    ) {
      const selected = await plan(row, now, event);
      let applied = 0;
      for (const item of selected.items) {
        const events: NotifyEvent[] = [];
        await inAutomationContext(db, () =>
          notifier(db).enter(events, () =>
            db.transaction(async () => {
              const current = await find(row.space_id, row.id);
              if (!current.enabled || current.version !== row.version)
                throw new AppError(409, "version_conflict", "Rule changed during execution");
              const locked = await db
                .prepare("UPDATE automation_schedules SET version=version WHERE id=? AND version=? AND enabled=1")
                .run(row.id, row.version);
              if (!locked.changes) throw new AppError(409, "version_conflict", "Rule changed during execution");
              const actor = await author(current);
              const period = item.period ?? selected.period;
              const previous = (await db
                .prepare(
                  "SELECT id,result,at FROM automation_schedule_runs WHERE rule_id=? AND period_key=? AND target_key=?",
                )
                .get(row.id, period, item.key)) as { id: string; result: string; at: number } | undefined;
              if (previous) {
                // Only failed transitions may release a slot. Successful effects and creation
                // slots remain permanent; all contenders serialize on the rule row above.
                if (previous.result !== "failed" || selected.input.action.kind !== "transition") return;
                if (!manualRetry && now - previous.at < TRANSITION_RETRY_MS) return;
                // Preserve the complete prior attempt before claiming its slot again. Both
                // statements and the new attempt commit together, including on mutation failure.
                await db
                  .prepare(
                    "INSERT INTO automation_schedule_failed_runs(id,rule_id,rule_version,period_key,target_key,ticket_id,at,result,detail) SELECT id,rule_id,rule_version,period_key,target_key,ticket_id,at,result,detail FROM automation_schedule_runs WHERE id=? AND result='failed'",
                  )
                  .run(previous.id);
                await db
                  .prepare("DELETE FROM automation_schedule_runs WHERE id=? AND result='failed'")
                  .run(previous.id);
              }
              const id = randomUUID();
              const claim = await db
                .prepare(
                  "INSERT INTO automation_schedule_runs(id,rule_id,rule_version,period_key,target_key,at,result) VALUES(?,?,?,?,?,?,'running') ON CONFLICT(rule_id,period_key,target_key) DO NOTHING",
                )
                .run(id, row.id, row.version, period, item.key, now);
              if (!claim.changes) return;
              try {
                const card = await db.transaction(async () => {
                  const result = await mutate(current, actor, selected.input, item);
                  await notifier(db).flush(events, { dispatch: false });
                  return result;
                })();
                await db
                  .prepare("UPDATE automation_schedule_runs SET result='applied',ticket_id=? WHERE id=?")
                  .run(card.id, id);
                applied++;
              } catch (error) {
                events.length = 0;
                await db
                  .prepare("UPDATE automation_schedule_runs SET result='failed',detail=? WHERE id=?")
                  .run(error instanceof AppError ? error.code : "internal_error", id);
              }
            })(),
          ),
        );
      }
      return { applied };
    },
    async run(viewer: UserRow, spaceId: string, id: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      const row = await find(spaceId, id);
      if (!row.enabled) throw new AppError(409, "conflict", "Enable the reviewed schedule explicitly first");
      return service.execute(row, Date.now(), undefined, true);
    },
    async runs(viewer: UserRow, spaceId: string, id: string) {
      await requireAutomationAdmin(db, viewer, spaceId);
      await find(spaceId, id);
      const rows = (await db
        .prepare(
          "SELECT id,rule_version,period_key,at,result,detail FROM automation_schedule_runs WHERE rule_id=? UNION ALL SELECT id,rule_version,period_key,at,result,detail FROM automation_schedule_failed_runs WHERE rule_id=? ORDER BY at DESC,id DESC LIMIT 100",
        )
        .all(id, id)) as {
        id: string;
        rule_version: number;
        period_key: string;
        at: number;
        result: string;
        detail: string;
      }[];
      return rows.map(({ period_key, ...row }) => ({
        ...row,
        period:
          period_key.startsWith("day:") || period_key.startsWith("week:")
            ? period_key
            : period_key.startsWith("event:")
              ? "event"
              : "date",
      }));
    },
    async event(ticketId: string, event: string, eventId: string) {
      const rows = (await db
        .prepare(
          "SELECT r.* FROM automation_schedules r JOIN tickets t ON t.space_id=r.space_id WHERE t.id=? AND r.enabled=1 AND r.trigger_kind='event' ORDER BY r.id",
        )
        .all(ticketId)) as RuleRow[];
      for (const row of rows) {
        const input = JSON.parse(row.config) as ScheduledRuleInput;
        if (input.schedule.kind !== "event" || input.schedule.event !== event) continue;
        try {
          await service.execute(row, Date.now(), { ticketId, event, eventId });
        } catch (error) {
          await db
            .prepare(
              "INSERT INTO automation_schedule_runs(id,rule_id,rule_version,period_key,target_key,at,result,detail) VALUES(?,?,?,?,?,?,'failed',?) ON CONFLICT(rule_id,period_key,target_key) DO NOTHING",
            )
            .run(
              randomUUID(),
              row.id,
              row.version,
              `event:${eventId}`,
              "rule",
              Date.now(),
              error instanceof AppError ? error.code : "internal_error",
            );
        }
      }
    },
    async tick(now = Date.now()) {
      let after = scanCursor,
        processed = 0;
      while (processed < 100) {
        const rows = (await db
          .prepare(
            "SELECT * FROM automation_schedules WHERE enabled=1 AND trigger_kind<>'event' AND id>? AND NOT EXISTS(SELECT 1 FROM space_lifecycle sl WHERE sl.space_id=automation_schedules.space_id AND sl.deleted_at IS NOT NULL) ORDER BY id LIMIT 20",
          )
          .all(after)) as RuleRow[];
        if (!rows.length) {
          scanCursor = "";
          break;
        }
        for (const row of rows) {
          try {
            await service.execute(row, now);
          } catch (error) {
            const config = JSON.parse(row.config) as ScheduledRuleInput;
            const period = localScheduleTime(config.schedule, now).period;
            await db
              .prepare(
                "INSERT INTO automation_schedule_runs(id,rule_id,rule_version,period_key,target_key,at,result,detail) VALUES(?,?,?,?,?,?,'failed',?) ON CONFLICT(rule_id,period_key,target_key) DO NOTHING",
              )
              .run(
                randomUUID(),
                row.id,
                row.version,
                period,
                "rule",
                now,
                error instanceof AppError ? error.code : "internal_error",
              );
          }
          after = row.id;
          scanCursor = after;
          processed++;
        }
      }
      return { processed };
    },
  };
  return service;
}
