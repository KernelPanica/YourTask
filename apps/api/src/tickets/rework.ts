import { jsonEach } from "../db/product-sql.js";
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

export function reworkService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const history = historyService(db);
  const access = accessService(db);
  const schemes = schemeService(db);
  const comments = commentService(db, keyPrefix);
  const meta = (id: string) =>
    db.prepare("SELECT * FROM ticket_rework WHERE ticket_id = ?").get(id) as ReworkRow | undefined;
  const typeKey = (id: string) =>
    (db.prepare("SELECT key FROM ticket_types WHERE id = ?").get(id) as { key: string }).key;
  const statusName = (id: string) =>
    (db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(id) as { name: string }).name;
  const featureRef = (ticket: Ticket) => ({ id: ticket.id, key: ticket.key, title: ticket.title });
  function checkVersion(viewer: UserRow, row: TicketRow, version: number) {
    if (row.version !== version)
      throw new AppError(409, "version_conflict", "Refresh the ticket and try again", undefined, {
        current: tickets.get(viewer, row.id),
      });
    if (row.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
  }
  function ownerId(feature: Ticket) {
    const own = meta(feature.id)?.owner_id;
    const active = (id: string) =>
      Boolean(db.prepare("SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL").get(id));
    if (own && active(own)) return own;
    if (feature.people.customer && active(feature.people.customer.id)) return feature.people.customer.id;
    const streams = Array.isArray(feature.values.stream) ? feature.values.stream : [];
    const guilds = db
      .prepare(
        `SELECT key, name, lead_id FROM guilds WHERE id IN (SELECT value FROM ${jsonEach(db)}(?)) AND lead_id IS NOT NULL ORDER BY id`,
      )
      .all(JSON.stringify(streams)) as { key: string | null; name: string; lead_id: string }[];
    return (
      guilds.find(
        (guild) =>
          active(guild.lead_id) && (guild.key?.toLowerCase() === "gd" || guild.name.toLocaleLowerCase("ru") === "гд"),
      )?.lead_id ?? null
    );
  }
  function canDecide(viewer: UserRow, feature: Ticket) {
    return (viewer.role === "superadmin" && !viewer.lensProfileId) || ownerId(feature) === viewer.id;
  }
  function canSetOwner(viewer: UserRow, feature: Ticket) {
    if (viewer.lensProfileId || !feature.permissions.assign || !feature.permissions.edit) return false;
    if (canDecide(viewer, feature)) return true;
    const pm = db.prepare("SELECT pm_id FROM feature_teams WHERE id = ?").get(feature.values.team ?? null) as
      | { pm_id: string | null }
      | undefined;
    return pm?.pm_id === viewer.id;
  }
  function featureFor(viewer: UserRow, key: string) {
    const loaded = tickets.load(viewer, key);
    const record = meta(loaded.row.id);
    const feature = tickets.get(viewer, record?.feature_id ?? loaded.row.id);
    if (typeKey(feature.typeId) !== "story")
      throw new AppError(422, "validation_failed", "Test bugs belong to a story");
    return feature;
  }
  function bugFor(viewer: UserRow, key: string) {
    const loaded = tickets.load(viewer, key);
    const record = meta(loaded.row.id);
    if (!record?.feature_id) throw new AppError(404, "not_found", "This ticket is not a test bug");
    return {
      loaded,
      record,
      ticket: tickets.get(viewer, loaded.row.id),
      feature: tickets.get(viewer, record.feature_id),
    };
  }
  function item(viewer: UserRow, ticket: Ticket, record: ReworkRow, feature: Ticket): ReworkBug {
    const test = statusName(ticket.statusId) === "Test";
    const active =
      !ticket.archived &&
      schemes.get(viewer, ticket.typeId, ticket.spaceId).statuses.find((status) => status.id === ticket.statusId)
        ?.category !== "done";
    const assignee = ticket.people.assignees.some((person) => person.id === viewer.id);
    const tester = ticket.people.tester?.id === viewer.id || feature.people.tester?.id === viewer.id;
    return {
      ticket,
      featureAssignees: feature.people.assignees,
      feature: featureRef(feature),
      statusName: statusName(ticket.statusId),
      decision: record.decision,
      foundIn: record.found_in ?? "test",
      reworkRounds: record.rework_rounds,
      fixState: record.fix_state,
      suggestedDecision:
        ticket.values.severity === "field-severity-critical" || ticket.values.severity === "field-severity-blocker"
          ? "before_acceptance"
          : null,
      canDecide: active && canDecide(viewer, feature),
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
  function recordChange(viewer: UserRow, row: TicketRow, before: Ticket, detail: string, fields: [string, unknown][]) {
    const now = Date.now();
    db.prepare(
      `UPDATE tickets SET ${fields.map(([name]) => `${name} = ?, `).join("")}version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?`,
    ).run(...fields.map(([, value]) => value), now, viewer.id, row.id);
    history.record(
      row.id,
      tickets.actorOf(viewer, detail),
      history.diff(before, tickets.snapshot(tickets.byId(row.id))),
      now,
    );
    tickets.rollups.recompute([row.id]);
  }
  const service = {
    view(viewer: UserRow, key: string): ReworkView {
      const feature = featureFor(viewer, key);
      const records = db
        .prepare(
          `SELECT r.* FROM ticket_rework r JOIN tickets t ON t.id = r.ticket_id WHERE r.feature_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")} ORDER BY t.number`,
        )
        .all(feature.id) as ReworkRow[];
      const accs = access.evaluateMany(
        viewer,
        records.map((record) => record.ticket_id),
      );
      const bugs = records
        .filter((record) => accs.get(record.ticket_id)?.level === "full")
        .map((record) => item(viewer, tickets.get(viewer, record.ticket_id), record, feature));
      const active = bugs.filter(
        (bug) =>
          !schemes
            .get(viewer, bug.ticket.typeId, bug.ticket.spaceId)
            .statuses.find((status) => status.id === bug.ticket.statusId)?.outcomes.length,
      );
      return {
        feature: { ...featureRef(feature), version: feature.version },
        owner: tickets.personRef(ownerId(feature)),
        bugs,
        counts: {
          undecided: active.filter((bug) => !bug.decision).length,
          rework: active.filter((bug) => bug.decision === "before_acceptance").length,
          known: active.filter((bug) => bug.decision === "later").length,
        },
        canReport:
          feature.permissions.comment &&
          (feature.people.tester?.id === viewer.id || viewer.role === "superadmin") &&
          Boolean(ownerId(feature)) &&
          (statusName(feature.statusId) === "Test" || Boolean(feature.outcome)),
        canSetOwner: canSetOwner(viewer, feature),
      };
    },
    setOwner(viewer: UserRow, key: string, version: number, id: string | null) {
      return db.transaction(() => {
        const feature = featureFor(viewer, key);
        const { row, acc } = tickets.load(viewer, feature.id);
        tickets.requireRight(acc, "assign");
        tickets.requireRight(acc, "edit");
        if (!canSetOwner(viewer, feature))
          throw new AppError(403, "forbidden", "Only the owner or PM can change the feature owner");
        checkVersion(viewer, row, version);
        if (id) {
          requireVisiblePeople(db, viewer, [id], "ownerId");
          if (!db.prepare("SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL").get(id)) {
            throw new AppError(422, "validation_failed", "Choose an active feature owner");
          }
        }
        const before = ownerId(feature);
        db.prepare(
          "INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?) ON CONFLICT(ticket_id) DO UPDATE SET owner_id=excluded.owner_id",
        ).run(feature.id, id);
        db.prepare("UPDATE tickets SET version=version+1,updated_at=?,updated_by=? WHERE id=?").run(
          Date.now(),
          viewer.id,
          feature.id,
        );
        history.record(feature.id, tickets.actorOf(viewer), [
          {
            field: "owner",
            from: before ? { raw: before, text: tickets.personRef(before)?.name ?? before } : null,
            to: id ? { raw: id, text: tickets.personRef(id)?.name ?? id } : null,
          },
        ]);
        return service.view(viewer, feature.key);
      })();
    },
    report(
      viewer: UserRow,
      key: string,
      input: { version: number; title: string; evidence: string; severity?: string },
    ) {
      return db.transaction(() => {
        const feature = featureFor(viewer, key);
        const { row, acc } = tickets.load(viewer, feature.id);
        tickets.requireRight(acc, "comment");
        checkVersion(viewer, row, input.version);
        if (feature.people.tester?.id !== viewer.id && viewer.role !== "superadmin")
          throw new AppError(403, "forbidden", "Only the feature's tester can report its test bugs");
        const owner = ownerId(feature);
        if (!owner)
          throw new AppError(422, "validation_failed", "Choose the feature owner before reporting a test bug");
        const foundIn = feature.outcome ? "after_done" : "test";
        if (foundIn === "test" && statusName(feature.statusId) !== "Test")
          throw new AppError(409, "conflict", "Report a test bug while the story is in Test");
        if (!input.title.trim() || !input.evidence.trim())
          throw new AppError(400, "validation_failed", "Provide the problem and evidence");
        const bugType = db.prepare("SELECT id FROM ticket_types WHERE key='bug'").get() as { id: string } | undefined;
        if (!bugType) throw new AppError(422, "validation_failed", "Configure a bug type first");
        const template = db
          .prepare("SELECT id FROM ticket_templates WHERE type_id=? ORDER BY is_system DESC,position LIMIT 1")
          .get(bugType.id) as { id: string } | undefined;
        const created = tickets.create(viewer, {
          spaceId: feature.spaceId,
          typeId: bugType.id,
          title: input.title,
          ...(template ? { templateId: template.id } : {}),
        });
        const scheme = schemes.get(viewer, created.typeId, created.spaceId);
        const backlog = scheme.statuses.find((status) => status.name === "Backlog");
        if (!backlog) throw new AppError(422, "validation_failed", "Configure a Backlog status for bugs");
        const allowed = new Set(
          (
            db
              .prepare(
                "SELECT f.key FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=?",
              )
              .all(bugType.id) as { key: string }[]
          ).map(({ key }) => key),
        );
        const values = { ...created.values };
        for (const field of ["team", "stream"] as const)
          if (allowed.has(field) && feature.values[field] !== undefined) values[field] = feature.values[field]!;
        if (input.severity) {
          const valid = db
            .prepare(
              "SELECT 1 FROM ticket_field_options o JOIN ticket_fields f ON f.id=o.field_id WHERE f.key='severity' AND o.id=?",
            )
            .get(input.severity);
          if (!valid) throw new AppError(400, "validation_failed", "Unknown severity");
          values.severity = input.severity;
        }
        const description = `${created.description}\n\n## Найденная проблема\n${input.title.trim()}\n\n## Наблюдение и воспроизведение\n${input.evidence.trim()}\n`;
        db.prepare(
          "UPDATE tickets SET description=?,field_values=?,status_changed_at=CASE WHEN status_id<>? THEN ? ELSE status_changed_at END,status_id=?,version=version+1 WHERE id=?",
        ).run(description, JSON.stringify(values), backlog.id, Date.now(), backlog.id, created.id);
        db.prepare("INSERT INTO ticket_rework(ticket_id,feature_id,found_in) VALUES (?,?,?)").run(
          created.id,
          feature.id,
          foundIn,
        );
        db.prepare(
          "INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?) ON CONFLICT(ticket_id) DO UPDATE SET owner_id=excluded.owner_id",
        ).run(feature.id, owner);
        if (feature.people.tester)
          db.prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'tester',0)").run(
            created.id,
            feature.people.tester.id,
          );
        const causes = db.prepare("SELECT id FROM link_types WHERE key='causes'").get() as { id: string } | undefined;
        if (!causes) throw new AppError(422, "validation_failed", "Configure the causes link type");
        db.prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES (?,?,?,?,?,?)").run(
          randomUUID(),
          causes.id,
          feature.id,
          created.id,
          viewer.id,
          Date.now(),
        );
        history.record(
          created.id,
          tickets.actorOf(viewer, "test bug"),
          history.diff(created, tickets.snapshot(tickets.byId(created.id))),
        );
        history.record(feature.id, tickets.actorOf(viewer, "test bug"), [
          { field: "links", from: null, to: { raw: created.key, text: created.key } },
        ]);
        db.prepare("UPDATE tickets SET version=version+1,updated_at=?,updated_by=? WHERE id=?").run(
          Date.now(),
          viewer.id,
          feature.id,
        );
        tickets.rollups.recompute([feature.id]);
        notifier(db).publish({
          kind: "bug_reported",
          actorId: viewer.id,
          recipients: [owner],
          entries: [{ ticketId: created.id, featureId: feature.id, excerpt: input.evidence }],
        });
        return { ticket: tickets.get(viewer, created.id), feature: service.view(viewer, feature.key) };
      })();
    },
    decide(viewer: UserRow, key: string, input: { version: number; decision: BugDecision; assigneeIds?: string[] }) {
      return db.transaction(() => {
        const { loaded, record, ticket, feature } = bugFor(viewer, key);
        checkVersion(viewer, loaded.row, input.version);
        if (!canDecide(viewer, feature))
          throw new AppError(403, "forbidden", "Only the feature owner decides how to handle its bugs");
        if (
          schemes.get(viewer, ticket.typeId, ticket.spaceId).statuses.find((status) => status.id === ticket.statusId)
            ?.category === "done"
        ) {
          throw new AppError(409, "conflict", "The bug is already closed");
        }
        if (record.decision === input.decision) return tickets.get(viewer, ticket.id);
        const scheme = schemes.get(viewer, ticket.typeId, ticket.spaceId);
        const fields: [string, unknown][] = [];
        const values = { ...ticket.values, bug_decision: decisionValue[input.decision] };
        if (input.decision === "before_acceptance") {
          const assignees = input.assigneeIds ?? feature.people.assignees.map(({ id }) => id);
          const available = new Set(feature.people.assignees.map(({ id }) => id));
          if (!assignees.length || assignees.some((id) => !available.has(id)))
            throw new AppError(422, "validation_failed", "Choose one or more of the feature's assignees");
          requireVisiblePeople(db, viewer, assignees, "assigneeIds");
          const target = scheme.statuses.find((status) => status.name === "To Do");
          if (!target) throw new AppError(422, "validation_failed", "Configure a To Do status for bugs");
          db.prepare("DELETE FROM ticket_people WHERE ticket_id=? AND role='assignee'").run(ticket.id);
          const insert = db.prepare(
            "INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',?)",
          );
          [...new Set(assignees)].forEach((id, index) => insert.run(ticket.id, id, index));
          tickets.assertRequirements(target, tickets.snapshot(tickets.byId(ticket.id)));
          if (statusName(ticket.statusId) === "Backlog") {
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
        db.prepare("UPDATE ticket_rework SET decision=? WHERE ticket_id=?").run(input.decision, ticket.id);
        recordChange(viewer, loaded.row, ticket, `bug decision:${input.decision}`, fields);
        if (input.decision === "before_acceptance")
          notifier(db).publish({
            kind: "rework_required",
            actorId: viewer.id,
            recipients: feature.people.assignees.map(({ id }) => id),
            entries: [{ ticketId: ticket.id, featureId: feature.id }],
          });
        return tickets.get(viewer, ticket.id);
      })();
    },
    fix(viewer: UserRow, key: string, version: number) {
      return db.transaction(() => {
        const { loaded, record, ticket, feature } = bugFor(viewer, key);
        checkVersion(viewer, loaded.row, version);
        if (!item(viewer, ticket, record, feature).canFix)
          throw new AppError(403, "forbidden", "Only an assigned fixer can mark this bug fixed");
        const scheme = schemes.get(viewer, ticket.typeId, ticket.spaceId);
        const target = scheme.statuses.find((status) => status.name === "Test");
        if (!target) throw new AppError(422, "validation_failed", "Configure a Test status for bugs");
        comments.create(viewer, ticket.key, "Исправлено. Передано на повторную проверку.");
        if (statusName(ticket.statusId) !== "Test") tickets.assertRequirements(target, ticket);
        db.prepare("UPDATE ticket_rework SET fix_state='waiting_review' WHERE ticket_id=?").run(ticket.id);
        const fields: [string, unknown][] = [];
        if (ticket.statusId !== target.id) fields.push(["status_id", target.id], ["status_changed_at", Date.now()]);
        recordChange(viewer, loaded.row, ticket, "rework fixed", fields);
        history.record(ticket.id, tickets.actorOf(viewer), [
          {
            field: "fixState",
            from: { raw: record.fix_state, text: record.fix_state },
            to: { raw: "waiting_review", text: "waiting_review" },
          },
        ]);
        const tester = ticket.people.tester ?? feature.people.tester;
        notifier(db).publish({
          kind: "rework_ready",
          actorId: viewer.id,
          recipients: tester ? [tester.id] : [],
          entries: [{ ticketId: ticket.id, featureId: feature.id }],
        });
        return tickets.get(viewer, ticket.id);
      })();
    },
    reject(viewer: UserRow, key: string, version: number, comment: string) {
      return db.transaction(() => {
        const { loaded, record, ticket, feature } = bugFor(viewer, key);
        checkVersion(viewer, loaded.row, version);
        if (!item(viewer, ticket, record, feature).canReject)
          throw new AppError(403, "forbidden", "Only the tester can reject this verification");
        if (!comment.trim())
          throw new AppError(400, "validation_failed", "Explain what did not pass", [
            { field: "comment", message: "required" },
          ]);
        comments.create(viewer, key, comment);
        db.prepare(
          "UPDATE ticket_rework SET fix_state='waiting_fix',rework_rounds=rework_rounds+1 WHERE ticket_id=?",
        ).run(ticket.id);
        recordChange(viewer, loaded.row, ticket, "rework rejected", []);
        history.record(ticket.id, tickets.actorOf(viewer), [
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
        notifier(db).publish({
          kind: "rework_required",
          actorId: viewer.id,
          recipients: feature.people.assignees.map(({ id }) => id),
          entries: [{ ticketId: ticket.id, featureId: feature.id, excerpt: comment }],
        });
        return tickets.get(viewer, ticket.id);
      })();
    },
    close(viewer: UserRow, key: string, version: number, comment: string) {
      return db.transaction(() => {
        const { loaded, record, ticket, feature } = bugFor(viewer, key);
        checkVersion(viewer, loaded.row, version);
        if (!item(viewer, ticket, record, feature).canClose)
          throw new AppError(403, "forbidden", "Only the tester can verify this submitted fix");
        if (!comment.trim())
          throw new AppError(400, "validation_failed", "Describe the verification", [
            { field: "comment", message: "required" },
          ]);
        const target = schemes
          .get(viewer, ticket.typeId, ticket.spaceId)
          .statuses.find((status) => status.category === "done" && status.outcomes.includes("fixed"));
        if (!target) throw new AppError(422, "validation_failed", "Configure the fixed outcome for bugs");
        comments.create(viewer, key, comment);
        return tickets.transition(viewer, key, { version, statusId: target.id, outcome: "fixed" });
      })();
    },
    mine(viewer: UserRow): ReworkBug[] {
      const rows = db
        .prepare(
          `SELECT r.* FROM ticket_rework r JOIN tickets t ON t.id=r.ticket_id JOIN scheme_statuses s ON s.id=t.status_id WHERE r.decision='before_acceptance' AND t.deleted_at IS NULL AND t.archived_at IS NULL AND s.category<>'done' AND ${visibleSql(viewer, "t.is_test")} AND EXISTS(SELECT 1 FROM ticket_people p WHERE p.ticket_id=r.feature_id AND p.role='assignee' AND p.user_id=?) ORDER BY t.number`,
        )
        .all(viewer.id) as ReworkRow[];
      const visible = access.evaluateMany(viewer, [
        ...rows.map((row) => row.ticket_id),
        ...rows.flatMap((row) => (row.feature_id ? [row.feature_id] : [])),
      ]);
      return rows
        .filter((row) => visible.get(row.ticket_id)?.level === "full" && visible.get(row.feature_id!)?.level === "full")
        .map((row) => item(viewer, tickets.get(viewer, row.ticket_id), row, tickets.get(viewer, row.feature_id!)));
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
    async (request) => service.view(requireAuth(request).user, (request.params as { key: string }).key),
  );
  app.get(
    "/api/v1/rework/mine",
    { schema: { tags: ["rework"], response: { 200: loose, ...problemResponses } } },
    async (request) => ({ items: service.mine(requireAuth(request).user) }),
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
      return service.setOwner(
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
    (viewer, key, body) => service.report(viewer, key, body),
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
    (viewer, key, body) => service.decide(viewer, key, body),
  );
  route("/api/v1/tickets/:key/rework/fix", { version }, ["version"], (viewer, key, body: { version: number }) =>
    service.fix(viewer, key, body.version),
  );
  route(
    "/api/v1/tickets/:key/rework/reject",
    { version, comment: { type: "string", minLength: 1, maxLength: 20000 } },
    ["version", "comment"],
    (viewer, key, body: { version: number; comment: string }) =>
      service.reject(viewer, key, body.version, body.comment),
  );
  route(
    "/api/v1/tickets/:key/rework/close",
    { version, comment: { type: "string", minLength: 1, maxLength: 20000 } },
    ["version", "comment"],
    (viewer, key, body: { version: number; comment: string }) => service.close(viewer, key, body.version, body.comment),
  );
};
