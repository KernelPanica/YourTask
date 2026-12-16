import { randomUUID } from "node:crypto";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import type { FastifyPluginAsync } from "fastify";
import type { SharedWorkView, SharedTeam } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import { AppError, problemResponses } from "../errors.js";
import { requireVisiblePeople, visibleSql } from "../directory/common.js";
import { accessService } from "../access/service.js";
import { json } from "../ticket-types/common.js";
import { ticketService } from "./service.js";
import { historyService } from "./history.js";
import { sharedTeams, notifyShared } from "./shared-meta.js";

export function sharedWorkService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const access = accessService(db);
  const history = historyService(db);
  const shared = (viewer: UserRow, key: string) => {
    const result = tickets.load(viewer, key);
    if (json<Record<string, unknown>>(result.row.field_values, {}).team)
      throw new AppError(422, "validation_failed", "A shared task must have no owning team");
    return result;
  };
  function configure(viewer: UserRow, key: string, version: number) {
    const loaded = shared(viewer, key);
    if (loaded.row.version !== version)
      throw new AppError(409, "version_conflict", "Refresh the shared task and try again", undefined, {
        current: tickets.get(viewer, key),
      });
    if (loaded.row.archived_at !== null)
      throw new AppError(409, "conflict", "Restore the shared task from the archive first");
    tickets.requireRight(loaded.acc, "assign");
    tickets.requireRight(loaded.acc, "edit");
    return loaded;
  }
  function teams(viewer: UserRow, ids: string[]) {
    const unique = [...new Set(ids)];
    const rows = db
      .prepare(
        `SELECT id, name FROM feature_teams WHERE id IN (SELECT value FROM ${jsonEach(db)}(?)) AND ${visibleSql(viewer)}`,
      )
      .all(JSON.stringify(unique)) as SharedTeam[];
    if (rows.length !== unique.length)
      throw new AppError(422, "validation_failed", "Choose existing participating teams");
    return rows;
  }
  function persist(viewer: UserRow, id: string, values: Record<string, unknown>, detail: string) {
    const before = tickets.snapshot(tickets.byId(id));
    db.prepare(
      "UPDATE tickets SET field_values = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?",
    ).run(JSON.stringify(values), Date.now(), viewer.id, id);
    history.record(id, tickets.actorOf(viewer, detail), history.diff(before, tickets.snapshot(tickets.byId(id))));
    tickets.rollups.recompute([id]);
  }
  const service = {
    view(viewer: UserRow, key: string): SharedWorkView {
      const { row, acc } = shared(viewer, key);
      const values = json<Record<string, unknown>>(row.field_values, {});
      const children = db
        .prepare(
          `SELECT t.id, ${jsonExtract(db)}(t.field_values, '$.team') AS team, s.name AS "statusName" FROM ticket_parents p
          JOIN tickets t ON t.id = p.child_id JOIN scheme_statuses s ON s.id = t.status_id
          WHERE p.parent_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
            AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id) ORDER BY p.position`,
        )
        .all(row.id) as { id: string; team: string | null; statusName: string }[];
      const rights = access.evaluateMany(
        viewer,
        children.map(({ id }) => id),
      );
      const teamName = db.prepare("SELECT id, name FROM feature_teams WHERE id = ?");
      const parts = children
        .filter(({ id }) => rights.get(id)?.level === "full")
        .map(({ id, team, statusName }) => {
          const ticket = tickets.get(viewer, id);
          return {
            ticket,
            team:
              team && !ticket.masked.includes("team") ? ((teamName.get(team) as SharedTeam | undefined) ?? null) : null,
            statusName,
          };
        });
      const ticket = tickets.get(viewer, row.id);
      const canEdit = row.archived_at === null && acc.rights.has("assign") && acc.rights.has("edit");
      const teamMasked = ticket.masked.includes("involvedTeams");
      const coordinatorMasked = ticket.masked.includes("coordinator");
      return {
        ticket,
        coordinator:
          !coordinatorMasked && typeof values.coordinator === "string" ? tickets.personRef(values.coordinator) : null,
        manualTeamIds:
          !teamMasked && Array.isArray(values.involvedTeams)
            ? values.involvedTeams.filter((id): id is string => typeof id === "string")
            : [],
        involvedTeams: teamMasked ? [] : sharedTeams(db, viewer, row.id),
        parts,
        canConfigure: canEdit && !teamMasked && !coordinatorMasked,
        canCreateParts: canEdit && access.spaceRights(viewer, row.space_id).has("create"),
      };
    },
    update(viewer: UserRow, key: string, input: { version: number; coordinatorId: string | null; teamIds: string[] }) {
      return db.transaction(() => {
        const { row, acc } = configure(viewer, key, input.version);
        const masked = access.maskedFields(acc.profiles);
        if (masked.has("coordinator") || masked.has("involvedTeams"))
          throw new AppError(403, "forbidden", "Shared task configuration is hidden from your role");
        teams(viewer, input.teamIds);
        if (input.coordinatorId) {
          requireVisiblePeople(db, viewer, [input.coordinatorId], "coordinatorId");
          if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND deactivated_at IS NULL").get(input.coordinatorId))
            throw new AppError(422, "validation_failed", "Choose an active coordinator");
        }
        const values = json<Record<string, unknown>>(row.field_values, {});
        values.involvedTeams = [...new Set(input.teamIds)];
        if (input.coordinatorId) values.coordinator = input.coordinatorId;
        else delete values.coordinator;
        persist(viewer, row.id, values, "shared task configuration");
        // The caller may hand coordination to another person while keeping read access.
        return service.view(viewer, key);
      })();
    },
    createParts(viewer: UserRow, key: string, input: { version: number; teamIds: string[]; typeId?: string }) {
      return db.transaction(() => {
        const { row } = configure(viewer, key, input.version);
        const chosen = teams(viewer, input.teamIds);
        if (!chosen.length) throw new AppError(422, "validation_failed", "Choose at least one participating team");
        const typeId = input.typeId ?? "type-task";
        const supported = db
          .prepare(
            "SELECT 1 FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=? AND f.key='team'",
          )
          .get(typeId);
        if (!supported) throw new AppError(422, "validation_failed", "The part type needs a team field");
        const existing = new Set(
          (
            db
              .prepare(
                `SELECT ${jsonExtract(db)}(t.field_values, '$.team') AS team FROM ticket_parents p JOIN tickets t ON t.id=p.child_id WHERE p.parent_id=? AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id)`,
              )
              .all(row.id) as { team: string | null }[]
          ).map(({ team }) => team),
        );
        const missing = chosen.filter(({ id }) => !existing.has(id));
        if (!missing.length) return service.view(viewer, key);
        const original = json<Record<string, unknown>>(row.field_values, {});
        persist(viewer, row.id, original, "shared task parts");
        const created: string[] = [];
        for (const team of missing) {
          const part = tickets.create(
            viewer,
            { spaceId: row.space_id, typeId, title: `${row.title} · ${team.name}`, parentKey: row.key },
            "shared task part",
          );
          const before = tickets.snapshot(tickets.byId(part.id));
          const partValues = { ...before.values, team: team.id };
          db.prepare("UPDATE tickets SET field_values=?,version=version+1,updated_at=?,updated_by=? WHERE id=?").run(
            JSON.stringify(partValues),
            Date.now(),
            viewer.id,
            part.id,
          );
          history.record(
            part.id,
            tickets.actorOf(viewer, "shared task part"),
            history.diff(before, tickets.snapshot(tickets.byId(part.id))),
          );
          const blocking = db.prepare("SELECT id FROM link_types WHERE key='blocks'").get() as
            | { id: string }
            | undefined;
          if (blocking)
            db.prepare(
              `INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
            ).run(randomUUID(), blocking.id, part.id, row.id, viewer.id, Date.now());
          if (blocking) {
            history.record(part.id, tickets.actorOf(viewer, "shared task dependency"), [
              { field: "links", from: null, to: { raw: row.key, text: `Блокирует ${row.key}` } },
            ]);
            history.record(row.id, tickets.actorOf(viewer, "shared task dependency"), [
              { field: "links", from: null, to: { raw: part.key, text: `Заблокирован ${part.key}` } },
            ]);
          }
          created.push(part.id);
        }
        tickets.rollups.recompute([row.id]);
        for (const childId of created) notifyShared(db, row.id, "shared_child_added", viewer.id, { childId });
        return service.view(viewer, key);
      })();
    },
  };
  return service;
}
export const sharedWorkRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  const service = sharedWorkService(db, keyPrefix);
  const params = { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 64 } } };
  const loose = { type: "object", additionalProperties: true };
  const version = { type: "integer", minimum: 1 };
  const teamIds = {
    type: "array",
    minItems: 0,
    maxItems: 100,
    uniqueItems: true,
    items: { type: "string", maxLength: 64 },
  };
  const response = { 200: loose, ...problemResponses };
  app.get("/api/v1/tickets/:key/shared", { schema: { tags: ["shared-work"], params, response } }, async (request) =>
    service.view(requireAuth(request).user, (request.params as { key: string }).key),
  );
  app.put(
    "/api/v1/tickets/:key/shared",
    {
      schema: {
        tags: ["shared-work"],
        params,
        response,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "coordinatorId", "teamIds"],
          properties: { version, coordinatorId: { type: ["string", "null"], maxLength: 64 }, teamIds },
        },
      },
    },
    async (request) =>
      service.update(requireAuth(request).user, (request.params as { key: string }).key, request.body as never),
  );
  app.post(
    "/api/v1/tickets/:key/shared/parts",
    {
      schema: {
        tags: ["shared-work"],
        params,
        response,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "teamIds"],
          properties: { version, teamIds, typeId: { type: "string", maxLength: 64 } },
        },
      },
    },
    async (request) =>
      service.createParts(requireAuth(request).user, (request.params as { key: string }).key, request.body as never),
  );
};
