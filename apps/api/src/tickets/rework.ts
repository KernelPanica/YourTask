import { filterSeries, forEachSeries, mapSeries } from "../db/series.js";
import { designLeads } from "./design-leads.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { BUG_DECISIONS, type BugDecision, type ReworkBug, type ReworkView, type Ticket } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { AppError, problemResponses } from "../errors.js";
import { requireVisiblePeople, visibleSql } from "../directory/common.js";
import { notifier } from "../notifications/service.js";
import { schemeService } from "../ticket-types/schemes.js";
import { ticketService, type TicketRow } from "./service.js";
import { historyService } from "./history.js";
import { commentService } from "./comments.js";

interface ReworkRow {
  ticket_id: string;
  owner_id: string | null;
  feature_id: string | null;
  found_in: "test" | "after_done" | null;
  decision: BugDecision | null;
  fix_state: "waiting_fix" | "waiting_review";
  rework_rounds: number;
}
const decisionValue = {
  before_acceptance: "field-bug-decision-before",
  later: "field-bug-decision-later",
  wont_fix: "field-bug-decision-wont-fix",
};

const reviewersOf = (ticket: Ticket) => ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : []);
const isReviewer = (ticket: Ticket, viewer: UserRow) => reviewersOf(ticket).some((person) => person.id === viewer.id);

export function reworkService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const history = historyService(db);
  const access = accessService(db);
  const schemes = schemeService(db);
  const comments = commentService(db, keyPrefix);
  const meta = async (id: string) =>
    (await db.prepare("SELECT * FROM ticket_rework WHERE ticket_id = ?").get(id)) as ReworkRow | undefined;
  const typeKey = async (id: string) =>
    ((await db.prepare("SELECT key FROM ticket_types WHERE id = ?").get(id)) as { key: string }).key;
  const statusName = async (id: string) =>
    ((await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(id)) as { name: string }).name;
  const featureRef = (ticket: Ticket) => ({ id: ticket.id, key: ticket.key, title: ticket.title });
  async function checkVersion(viewer: UserRow, row: TicketRow, version: number) {
    await tickets.checkVersion(viewer, row, version);
    if (row.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
  }
  async function ownerId(feature: Ticket) {
    const own = (await meta(feature.id))?.owner_id;
    const active = async (id: string) =>
      Boolean(await db.prepare("SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL").get(id));
    if (own && (await active(own))) return own;
    if (feature.people.customer && (await active(feature.people.customer.id))) return feature.people.customer.id;
    return (await designLeads(db, feature.values.stream))[0] ?? null;
  }
  async function canDecide(viewer: UserRow, feature: Ticket) {
    return viewer.role === "superadmin" || (await ownerId(feature)) === viewer.id;
  }
  async function canSetOwner(viewer: UserRow, feature: Ticket) {
    if (!feature.permissions.assign || !feature.permissions.edit) return false;
    if (await canDecide(viewer, feature)) return true;
    const pm = (await db.prepare("SELECT pm_id FROM feature_teams WHERE id = ?").get(feature.values.team ?? null)) as
      | { pm_id: string | null }
      | undefined;
    return pm?.pm_id === viewer.id;
  }
  async function featureFor(viewer: UserRow, key: string) {
    const loaded = await tickets.load(viewer, key);
    const record = await meta(loaded.row.id);
    const feature = await tickets.get(viewer, record?.feature_id ?? loaded.row.id);
    if ((await typeKey(feature.typeId)) !== "story")
      throw new AppError(422, "validation_failed", "Test bugs belong to a story");
    return feature;
  }
  async function bugFor(viewer: UserRow, key: string) {
    const loaded = await tickets.load(viewer, key);
    const record = await meta(loaded.row.id);
    if (!record?.feature_id) throw new AppError(404, "not_found", "This ticket is not a test bug");
    return {
      loaded,
      record,
      ticket: await tickets.get(viewer, loaded.row.id),
      feature: await tickets.get(viewer, record.feature_id),
    };
  }
  async function item(viewer: UserRow, ticket: Ticket, record: ReworkRow, feature: Ticket): Promise<ReworkBug> {
    const test = (await statusName(ticket.statusId)) === "Test";
    const active =
      !ticket.archived &&
      (await schemes.get(viewer, ticket.typeId, ticket.spaceId)).statuses.find(
        (status) => status.id === ticket.statusId,
      )?.category !== "done";
    const assignee = ticket.people.assignees.some((person) => person.id === viewer.id);
    const tester = isReviewer(ticket, viewer) || isReviewer(feature, viewer);
    return {
      ticket,
      featureAssignees: feature.people.assignees,
      feature: featureRef(feature),
      statusName: await statusName(ticket.statusId),
      decision: record.decision,
      foundIn: record.found_in ?? "test",
      reworkRounds: record.rework_rounds,
      fixState: record.fix_state,
      suggestedDecision:
        ticket.values.severity === "field-severity-critical" || ticket.values.severity === "field-severity-blocker"
          ? "before_acceptance"
          : null,
      canDecide: active && (await canDecide(viewer, feature)),
      canFix:
        active &&
        record.decision === "before_acceptance" &&
        record.fix_state === "waiting_fix" &&
        (assignee || viewer.role === "superadmin") &&
        ticket.permissions.status,
      canReject:
        active &&
        test &&
        record.fix_state === "waiting_review" &&
        (tester || viewer.role === "superadmin") &&
        ticket.permissions.comment,
      canClose:
        active &&
        test &&
        record.fix_state === "waiting_review" &&
        (tester || viewer.role === "superadmin") &&
        ticket.permissions.status,
    };
  }
  async function recordChange(
    viewer: UserRow,
    row: TicketRow,
    before: Ticket,
    detail: string,
    fields: [string, unknown][],
  ) {
    const now = Date.now();
    await tickets.writeVersion(viewer, row, fields, now);
    await history.record(
      row.id,
      tickets.actorOf(viewer, detail),
      await history.diff(before, await tickets.snapshot(await tickets.byId(row.id))),
      now,
    );
    await tickets.rollups.recompute([row.id]);
  }
  const service = {
    async view(viewer: UserRow, key: string): Promise<ReworkView> {
      const feature = await featureFor(viewer, key);
      const records = (await db
        .prepare(
          `SELECT r.* FROM ticket_rework r JOIN tickets t ON t.id = r.ticket_id WHERE r.feature_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")} ORDER BY t.number`,
        )
        .all(feature.id)) as ReworkRow[];
      const accs = await access.evaluateMany(
        viewer,
        records.map((record) => record.ticket_id),
      );
      const bugs = await mapSeries(
        records.filter((record) => accs.get(record.ticket_id)?.level === "full"),
        async (record) => await item(viewer, await tickets.get(viewer, record.ticket_id), record, feature),
      );
      const active = await filterSeries(
        bugs,
        async (bug) =>
          !(await schemes.get(viewer, bug.ticket.typeId, bug.ticket.spaceId)).statuses.find(
            (status) => status.id === bug.ticket.statusId,
          )?.outcomes.length,
      );
      return {
        feature: { ...featureRef(feature), version: feature.version },
        owner: await tickets.personRef(await ownerId(feature)),
        bugs,
        counts: {
          undecided: active.filter((bug) => !bug.decision).length,
          rework: active.filter((bug) => bug.decision === "before_acceptance").length,
          known: active.filter((bug) => bug.decision === "later").length,
        },
        canReport:
          feature.permissions.comment &&
          (isReviewer(feature, viewer) || viewer.role === "superadmin") &&
          Boolean(await ownerId(feature)) &&
          ((await statusName(feature.statusId)) === "Test" || Boolean(feature.outcome)),
        canSetOwner: await canSetOwner(viewer, feature),
      };
    },
    async setOwner(viewer: UserRow, key: string, version: number, id: string | null) {
      return await db.transaction(async () => {
        const feature = await featureFor(viewer, key);
        const { row, acc } = await tickets.load(viewer, feature.id);
        tickets.requireRight(acc, "assign");
        tickets.requireRight(acc, "edit");
        if (!(await canSetOwner(viewer, feature)))
          throw new AppError(403, "forbidden", "Only the owner or PM can change the feature owner");
        await checkVersion(viewer, row, version);
        if (id) {
          await requireVisiblePeople(db, viewer, [id], "ownerId");
          if (!(await db.prepare("SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL").get(id))) {
            throw new AppError(422, "validation_failed", "Choose an active feature owner");
          }
        }
        const before = await ownerId(feature);
        await tickets.writeVersion(viewer, row, []);
        await db
          .prepare(
            "INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?) ON CONFLICT(ticket_id) DO UPDATE SET owner_id=excluded.owner_id",
          )
          .run(feature.id, id);
        await history.record(feature.id, tickets.actorOf(viewer), [
          {
            field: "owner",
            from: before ? { raw: before, text: (await tickets.personRef(before))?.name ?? before } : null,
            to: id ? { raw: id, text: (await tickets.personRef(id))?.name ?? id } : null,
          },
        ]);
        return await service.view(viewer, feature.key);
      })();
    },
    async report(
      viewer: UserRow,
      key: string,
      input: { version: number; title: string; evidence: string; severity?: string },
    ) {
      return await db.transaction(async () => {
        const feature = await featureFor(viewer, key);
        const { row, acc } = await tickets.load(viewer, feature.id);
        tickets.requireRight(acc, "comment");
        await checkVersion(viewer, row, input.version);
        if (!isReviewer(feature, viewer) && viewer.role !== "superadmin")
          throw new AppError(403, "forbidden", "Only the feature's tester can report its test bugs");
        const owner = await ownerId(feature);
        if (!owner)
          throw new AppError(422, "validation_failed", "Choose the feature owner before reporting a test bug");
        const foundIn = feature.outcome ? "after_done" : "test";
        if (foundIn === "test" && (await statusName(feature.statusId)) !== "Test")
          throw new AppError(409, "conflict", "Report a test bug while the story is in Test");
        if (!input.title.trim() || !input.evidence.trim())
          throw new AppError(400, "validation_failed", "Provide the problem and evidence");
        const bugType = (await db.prepare("SELECT id FROM ticket_types WHERE key='bug'").get()) as
          | { id: string }
          | undefined;
        if (!bugType) throw new AppError(422, "validation_failed", "Configure a bug type first");
        const template = (await db
          .prepare("SELECT id FROM ticket_templates WHERE type_id=? ORDER BY is_system DESC,position LIMIT 1")
          .get(bugType.id)) as { id: string } | undefined;
        await tickets.writeVersion(viewer, row, []);
        const created = await tickets.create(viewer, {
          spaceId: feature.spaceId,
          typeId: bugType.id,
          title: input.title,
          ...(template ? { templateId: template.id } : {}),
        });
        const scheme = await schemes.get(viewer, created.typeId, created.spaceId);
        const backlog = scheme.statuses.find((status) => status.name === "Backlog");
        if (!backlog) throw new AppError(422, "validation_failed", "Configure a Backlog status for bugs");
        const allowed = new Set(
          (
            (await db
              .prepare(
                "SELECT f.key FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=?",
              )
              .all(bugType.id)) as { key: string }[]
          ).map(({ key }) => key),
        );
        const values = { ...created.values };
        for (const field of ["team", "stream"] as const)
          if (allowed.has(field) && feature.values[field] !== undefined) values[field] = feature.values[field]!;
        if (input.severity) {
          const valid = await db
            .prepare(
              "SELECT 1 FROM ticket_field_options o JOIN ticket_fields f ON f.id=o.field_id WHERE f.key='severity' AND o.id=?",
            )
            .get(input.severity);
          if (!valid) throw new AppError(400, "validation_failed", "Unknown severity");
          values.severity = input.severity;
        }
        const description = `${created.description}\n\n## Найденная проблема\n${input.title.trim()}\n\n## Наблюдение и воспроизведение\n${input.evidence.trim()}\n`;
        await db
          .prepare(
            "UPDATE tickets SET description=?,field_values=?,review_policy=?,status_changed_at=CASE WHEN status_id<>? THEN ? ELSE status_changed_at END,status_id=?,version=version+1 WHERE id=?",
          )
          .run(
            description,
            JSON.stringify(values),
            feature.reviewPolicy ?? "any",
            backlog.id,
            Date.now(),
            backlog.id,
            created.id,
          );
        await db
          .prepare("INSERT INTO ticket_rework(ticket_id,feature_id,found_in) VALUES (?,?,?)")
          .run(created.id, feature.id, foundIn);
        await db
          .prepare(
            "INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?) ON CONFLICT(ticket_id) DO UPDATE SET owner_id=excluded.owner_id",
          )
          .run(feature.id, owner);
        await forEachSeries(reviewersOf(feature), async (reviewer, position) => {
          await db
            .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'tester',?)")
            .run(created.id, reviewer.id, position);
        });
        const causes = (await db.prepare("SELECT id FROM link_types WHERE key='causes'").get()) as
          | { id: string }
          | undefined;
        if (!causes) throw new AppError(422, "validation_failed", "Configure the causes link type");
        await db
          .prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES (?,?,?,?,?,?)")
          .run(randomUUID(), causes.id, feature.id, created.id, viewer.id, Date.now());
        await history.record(
          created.id,
          tickets.actorOf(viewer, "test bug"),
          await history.diff(created, await tickets.snapshot(await tickets.byId(created.id))),
        );
        await history.record(feature.id, tickets.actorOf(viewer, "test bug"), [
          { field: "links", from: null, to: { raw: created.key, text: created.key } },
        ]);
        await tickets.rollups.recompute([feature.id]);
        await notifier(db).publish({
          kind: "bug_reported",
          actorId: viewer.id,
          recipients: [owner],
          entries: [{ ticketId: created.id, featureId: feature.id, excerpt: input.evidence }],
        });
        return { ticket: await tickets.get(viewer, created.id), feature: await service.view(viewer, feature.key) };
      })();
    },
    async decide(
      viewer: UserRow,
      key: string,
      input: { version: number; decision: BugDecision; assigneeIds?: string[] },
    ) {
      return await db.transaction(async () => {
        const { loaded, record, ticket, feature } = await bugFor(viewer, key);
        await checkVersion(viewer, loaded.row, input.version);
        if (!(await canDecide(viewer, feature)))
          throw new AppError(403, "forbidden", "Only the feature owner decides how to handle its bugs");
        if (
          (await schemes.get(viewer, ticket.typeId, ticket.spaceId)).statuses.find(
            (status) => status.id === ticket.statusId,
          )?.category === "done"
        ) {
          throw new AppError(409, "conflict", "The bug is already closed");
        }
        if (record.decision === input.decision) return await tickets.get(viewer, ticket.id);
        const scheme = await schemes.get(viewer, ticket.typeId, ticket.spaceId);
        const fields: [string, unknown][] = [];
        // A projected ticket may hide fields from its owner; preserve their stored values.
        const values = { ...JSON.parse(loaded.row.field_values), bug_decision: decisionValue[input.decision] };
        if (input.decision === "before_acceptance") {
          const assignees = input.assigneeIds ?? feature.people.assignees.map(({ id }) => id);
          const available = new Set(feature.people.assignees.map(({ id }) => id));
          if (!assignees.length || assignees.some((id) => !available.has(id)))
            throw new AppError(422, "validation_failed", "Choose one or more of the feature's assignees");
          await requireVisiblePeople(db, viewer, assignees, "assigneeIds");
          const target = scheme.statuses.find((status) => status.name === "To Do");
          if (!target) throw new AppError(422, "validation_failed", "Configure a To Do status for bugs");
          await db.prepare("DELETE FROM ticket_people WHERE ticket_id=? AND role='assignee'").run(ticket.id);
          const insert = db.prepare(
            "INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',?)",
          );
          await forEachSeries([...new Set(assignees)], async (id, index) => await insert.run(ticket.id, id, index));
          await tickets.assertRequirements(target, await tickets.snapshot(await tickets.byId(ticket.id)));
          if ((await statusName(ticket.statusId)) === "Backlog") {
            fields.push(["status_id", target.id], ["status_changed_at", Date.now()]);
          }
        }
        if (input.decision === "wont_fix") {
          const target = scheme.statuses.find(
            (status) => status.category === "done" && status.outcomes.includes("wont_fix"),
          );
          if (!target) throw new AppError(422, "validation_failed", "Configure the wont_fix outcome for bugs");
          fields.push(["status_id", target.id], ["outcome", "wont_fix"]);
          if (ticket.statusId !== target.id) fields.push(["status_changed_at", Date.now()]);
        }
        fields.push(["field_values", JSON.stringify(values)]);
        await db.prepare("UPDATE ticket_rework SET decision=? WHERE ticket_id=?").run(input.decision, ticket.id);
        await recordChange(viewer, loaded.row, ticket, `bug decision:${input.decision}`, fields);
        if (input.decision === "before_acceptance")
          await notifier(db).publish({
            kind: "rework_required",
            actorId: viewer.id,
            recipients: feature.people.assignees.map(({ id }) => id),
            entries: [{ ticketId: ticket.id, featureId: feature.id }],
          });
        return await tickets.get(viewer, ticket.id);
      })();
    },
    async fix(viewer: UserRow, key: string, version: number) {
      return await db.transaction(async () => {
        const { loaded, record, ticket, feature } = await bugFor(viewer, key);
        await checkVersion(viewer, loaded.row, version);
        if (!(await item(viewer, ticket, record, feature)).canFix)
          throw new AppError(403, "forbidden", "Only an assigned fixer can mark this bug fixed");
        const scheme = await schemes.get(viewer, ticket.typeId, ticket.spaceId);
        const target = scheme.statuses.find((status) => status.name === "Test");
        if (!target) throw new AppError(422, "validation_failed", "Configure a Test status for bugs");
        await comments.create(viewer, ticket.key, "Исправлено. Передано на повторную проверку.");
        if ((await statusName(ticket.statusId)) !== "Test") await tickets.assertRequirements(target, ticket);
        // Preserve Test and its age; a new review attempt has its own boundary.
        const startedAt = Date.now();
        const existing = (await db
          .prepare("SELECT id FROM ticket_comments WHERE ticket_id=? AND created_at>=?")
          .all(ticket.id, startedAt)) as { id: string }[];
        await history.record(
          ticket.id,
          tickets.actorOf(viewer),
          [
            {
              field: "reviewSubmission",
              fieldLabel: "Проверка исправления / Fix verification",
              from: null,
              to: {
                raw: { startedAt, excludedCommentIds: existing.map((comment) => comment.id) },
                text: "Новая проверка исправления / New fix verification",
              },
            },
          ],
          startedAt,
        );
        await db.prepare("UPDATE ticket_rework SET fix_state='waiting_review' WHERE ticket_id=?").run(ticket.id);
        const fields: [string, unknown][] = [];
        if (ticket.statusId !== target.id) fields.push(["status_id", target.id], ["status_changed_at", Date.now()]);
        await recordChange(viewer, loaded.row, ticket, "rework fixed", fields);
        await history.record(ticket.id, tickets.actorOf(viewer), [
          {
            field: "fixState",
            from: { raw: record.fix_state, text: record.fix_state },
            to: { raw: "waiting_review", text: "waiting_review" },
          },
        ]);
        const testers = reviewersOf(ticket).length ? reviewersOf(ticket) : reviewersOf(feature);
        await notifier(db).publish({
          kind: "rework_ready",
          actorId: viewer.id,
          recipients: testers.map((person) => person.id),
          entries: [{ ticketId: ticket.id, featureId: feature.id }],
        });
        return await tickets.get(viewer, ticket.id);
      })();
    },
    async reject(viewer: UserRow, key: string, version: number, comment: string) {
      return await db.transaction(async () => {
        const { loaded, record, ticket, feature } = await bugFor(viewer, key);
        await checkVersion(viewer, loaded.row, version);
        if (!(await item(viewer, ticket, record, feature)).canReject)
          throw new AppError(403, "forbidden", "Only the tester can reject this verification");
        if (!comment.trim())
          throw new AppError(400, "validation_failed", "Explain what did not pass", [
            { field: "comment", message: "required" },
          ]);
        await comments.create(viewer, key, comment);
        await db
          .prepare("UPDATE ticket_rework SET fix_state='waiting_fix',rework_rounds=rework_rounds+1 WHERE ticket_id=?")
          .run(ticket.id);
        await recordChange(viewer, loaded.row, ticket, "rework rejected", []);
        await history.record(ticket.id, tickets.actorOf(viewer), [
          {
            field: "reworkRounds",
            from: { raw: record.rework_rounds, text: String(record.rework_rounds) },
            to: { raw: record.rework_rounds + 1, text: String(record.rework_rounds + 1) },
          },
          {
            field: "fixState",
            from: { raw: record.fix_state, text: record.fix_state },
            to: { raw: "waiting_fix", text: "waiting_fix" },
          },
        ]);
        await notifier(db).publish({
          kind: "rework_required",
          actorId: viewer.id,
          recipients: feature.people.assignees.map(({ id }) => id),
          entries: [{ ticketId: ticket.id, featureId: feature.id, excerpt: comment }],
        });
        return await tickets.get(viewer, ticket.id);
      })();
    },
    async close(viewer: UserRow, key: string, version: number, comment: string) {
      return await db.transaction(async () => {
        const { loaded, record, ticket, feature } = await bugFor(viewer, key);
        await checkVersion(viewer, loaded.row, version);
        if (!(await item(viewer, ticket, record, feature)).canClose)
          throw new AppError(403, "forbidden", "Only the tester can verify this submitted fix");
        if (!comment.trim())
          throw new AppError(400, "validation_failed", "Describe the verification", [
            { field: "comment", message: "required" },
          ]);
        const target = (await schemes.get(viewer, ticket.typeId, ticket.spaceId)).statuses.find(
          (status) => status.category === "done" && status.outcomes.includes("fixed"),
        );
        if (!target) throw new AppError(422, "validation_failed", "Configure the fixed outcome for bugs");
        await comments.create(viewer, key, comment);
        return await tickets.transition(viewer, key, { version, statusId: target.id, outcome: "fixed" });
      })();
    },
    async mine(viewer: UserRow): Promise<ReworkBug[]> {
      const rows = (await db
        .prepare(
          `SELECT r.* FROM ticket_rework r JOIN tickets t ON t.id=r.ticket_id JOIN scheme_statuses s ON s.id=t.status_id WHERE r.decision='before_acceptance' AND t.deleted_at IS NULL AND t.archived_at IS NULL AND s.category<>'done' AND ${visibleSql(viewer, "t.is_test")} AND EXISTS(SELECT 1 FROM ticket_people p WHERE p.ticket_id=r.feature_id AND p.role='assignee' AND p.user_id=?) ORDER BY t.number`,
        )
        .all(viewer.id)) as ReworkRow[];
      const visible = await access.evaluateMany(viewer, [
        ...rows.map((row) => row.ticket_id),
        ...rows.flatMap((row) => (row.feature_id ? [row.feature_id] : [])),
      ]);
      return await mapSeries(
        rows.filter(
          (row) => visible.get(row.ticket_id)?.level === "full" && visible.get(row.feature_id!)?.level === "full",
        ),
        async (row) =>
          await item(viewer, await tickets.get(viewer, row.ticket_id), row, await tickets.get(viewer, row.feature_id!)),
      );
    },
  };
  return service;
}

export const reworkRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (app, { db, keyPrefix }) => {
  const service = reworkService(db, keyPrefix);
  const params = { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 64 } } } as const;
  const version = { type: "integer", minimum: 1 } as const;
  const loose = { type: "object", additionalProperties: true } as const;
  const route = (
    path: string,
    properties: Record<string, unknown>,
    required: string[],
    handler: (viewer: UserRow, key: string, body: never) => unknown,
  ) =>
    app.post(
      path,
      {
        schema: {
          tags: ["rework"],
          params,
          body: { type: "object", additionalProperties: false, properties, required },
          response: { 200: loose, ...problemResponses },
        },
      },
      async (request) =>
        handler(requireAuth(request).user, (request.params as { key: string }).key, request.body as never),
    );
  app.get(
    "/api/v1/tickets/:key/rework",
    { schema: { tags: ["rework"], params, response: { 200: loose, ...problemResponses } } },
    async (request) => await service.view(requireAuth(request).user, (request.params as { key: string }).key),
  );
  app.get(
    "/api/v1/rework/mine",
    { schema: { tags: ["rework"], response: { 200: loose, ...problemResponses } } },
    async (request) => ({ items: await service.mine(requireAuth(request).user) }),
  );
  app.put(
    "/api/v1/tickets/:key/owner",
    {
      schema: {
        tags: ["rework"],
        params,
        body: {
          type: "object",
          required: ["version", "ownerId"],
          additionalProperties: false,
          properties: { version, ownerId: { type: ["string", "null"], maxLength: 64 } },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) => {
      const body = request.body as { version: number; ownerId: string | null };
      return await service.setOwner(
        requireAuth(request).user,
        (request.params as { key: string }).key,
        body.version,
        body.ownerId,
      );
    },
  );
  route(
    "/api/v1/tickets/:key/test-bugs",
    {
      version,
      title: { type: "string", maxLength: 500, minLength: 1 },
      evidence: { type: "string", maxLength: 20000, minLength: 1 },
      severity: { type: "string", maxLength: 64 },
    },
    ["version", "title", "evidence"],
    async (viewer, key, body) => await service.report(viewer, key, body),
  );
  route(
    "/api/v1/tickets/:key/rework/decision",
    {
      version,
      decision: { type: "string", enum: BUG_DECISIONS },
      assigneeIds: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        uniqueItems: true,
        items: { type: "string", maxLength: 64 },
      },
    },
    ["version", "decision"],
    async (viewer, key, body) => await service.decide(viewer, key, body),
  );
  route(
    "/api/v1/tickets/:key/rework/fix",
    { version },
    ["version"],
    async (viewer, key, body: { version: number }) => await service.fix(viewer, key, body.version),
  );
  route(
    "/api/v1/tickets/:key/rework/reject",
    { version, comment: { type: "string", minLength: 1, maxLength: 20000 } },
    ["version", "comment"],
    async (viewer, key, body: { version: number; comment: string }) =>
      await service.reject(viewer, key, body.version, body.comment),
  );
  route(
    "/api/v1/tickets/:key/rework/close",
    { version, comment: { type: "string", minLength: 1, maxLength: 20000 } },
    ["version", "comment"],
    async (viewer, key, body: { version: number; comment: string }) =>
      await service.close(viewer, key, body.version, body.comment),
  );
};
