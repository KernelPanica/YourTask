import { mapSeries } from "../db/series.js";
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
import { ticketService, type TicketRow } from "./service.js";
import { historyService } from "./history.js";
import { sharedTeams, notifyShared } from "./shared-meta.js";

export function sharedWorkService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const access = accessService(db);
  const history = historyService(db);
  const shared = async (viewer: UserRow, key: string) => {
    const result = await tickets.load(viewer, key);
    if (json<Record<string, unknown>>(result.row.field_values, {}).team)
      throw new AppError(422, "validation_failed", "A shared task must have no owning team");
    return result;
  };
  async function configure(viewer: UserRow, key: string, version: number) {
    const loaded = await shared(viewer, key);
    await tickets.checkVersion(viewer, loaded.row, version);
    if (loaded.row.archived_at !== null)
      throw new AppError(409, "conflict", "Restore the shared task from the archive first");
    tickets.requireRight(loaded.acc, "assign");
    tickets.requireRight(loaded.acc, "edit");
    return loaded;
  }
  async function teams(viewer: UserRow, ids: string[]) {
    const unique = [...new Set(ids)];
    const rows = (await db
      .prepare(
        `SELECT id, name FROM feature_teams WHERE id IN (SELECT value FROM ${jsonEach(db)}(?)) AND ${visibleSql(viewer)}`,
      )
      .all(JSON.stringify(unique))) as SharedTeam[];
    if (rows.length !== unique.length)
      throw new AppError(422, "validation_failed", "Choose existing participating teams");
    return rows;
  }
  async function persist(viewer: UserRow, current: TicketRow, values: Record<string, unknown>, detail: string) {
    const { id } = current;
    const before = await tickets.snapshot(current);
    await tickets.writeVersion(viewer, current, [["field_values", JSON.stringify(values)]]);
    await history.record(
      id,
      tickets.actorOf(viewer, detail),
      await history.diff(before, await tickets.snapshot(await tickets.byId(id))),
    );
    await tickets.rollups.recompute([id]);
  }
  const service = {
    async view(viewer: UserRow, key: string): Promise<SharedWorkView> {
      const { row, acc } = await tickets.load(viewer, key);
      const values = json<Record<string, unknown>>(row.field_values, {});
      const children = (await db
        .prepare(
          `SELECT t.id, ${jsonExtract(db)}(t.field_values, '$.team') AS team, s.name AS "statusName" FROM ticket_parents p
          JOIN tickets t ON t.id = p.child_id JOIN scheme_statuses s ON s.id = t.status_id
          WHERE p.parent_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
            AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id) ORDER BY p.position`,
        )
        .all(row.id)) as { id: string; team: string | null; statusName: string }[];
      const rights = await access.evaluateMany(
        viewer,
        children.map(({ id }) => id),
      );
      const teamName = db.prepare("SELECT id, name FROM feature_teams WHERE id = ?");
      const parts = await mapSeries(
        children.filter(({ id }) => rights.get(id)?.level === "full"),
        async ({ id, team, statusName }) => {
          const ticket = await tickets.get(viewer, id);
          return {
            ticket,
            team:
              team && !ticket.masked.includes("team")
                ? (((await teamName.get(team)) as SharedTeam | undefined) ?? null)
                : null,
            statusName,
          };
        },
      );
      const ticket = await tickets.get(viewer, row.id);
      const canEdit = !values.team && row.archived_at === null && acc.rights.has("assign") && acc.rights.has("edit");
      const teamMasked = ticket.masked.includes("involvedTeams");
      const coordinatorMasked = ticket.masked.includes("coordinator");
      return {
        ticket,
        coordinator:
          !coordinatorMasked && typeof values.coordinator === "string"
            ? await tickets.personRef(values.coordinator)
            : null,
        manualTeamIds:
          !teamMasked && Array.isArray(values.involvedTeams)
            ? values.involvedTeams.filter((id): id is string => typeof id === "string")
            : [],
        involvedTeams: teamMasked ? [] : await sharedTeams(db, viewer, row.id),
        explicitlyShared:
          !values.team &&
          !teamMasked &&
          ((Array.isArray(values.involvedTeams) && values.involvedTeams.length > 0) ||
            (!coordinatorMasked && Boolean(values.coordinator))),
        computedTeams: teamMasked ? [] : await sharedTeams(db, viewer, row.id, "children"),
        parts,
        canConfigure: canEdit && !teamMasked && !coordinatorMasked,
        canCreateParts: canEdit && (await access.spaceRights(viewer, row.space_id)).has("create"),
      };
    },
    async update(
      viewer: UserRow,
      key: string,
      input: { version: number; coordinatorId: string | null; teamIds: string[] },
    ) {
      return await db.transaction(async () => {
        const { row, acc } = await configure(viewer, key, input.version);
        const masked = await access.maskedFields(acc.profiles);
        if (masked.has("coordinator") || masked.has("involvedTeams"))
          throw new AppError(403, "forbidden", "Shared task configuration is hidden from your role");
        await teams(viewer, input.teamIds);
        if (input.coordinatorId) {
          await requireVisiblePeople(db, viewer, [input.coordinatorId], "coordinatorId");
          if (
            !(await db.prepare("SELECT 1 FROM users WHERE id = ? AND deactivated_at IS NULL").get(input.coordinatorId))
          )
            throw new AppError(422, "validation_failed", "Choose an active coordinator");
        }
        const values = json<Record<string, unknown>>(row.field_values, {});
        values.involvedTeams = [...new Set(input.teamIds)];
        if (input.coordinatorId) values.coordinator = input.coordinatorId;
        else delete values.coordinator;
        await persist(viewer, row, values, "shared task configuration");
        // The caller may hand coordination to another person while keeping read access.
        return await service.view(viewer, key);
      })();
    },
    async createParts(viewer: UserRow, key: string, input: { version: number; teamIds: string[]; typeId?: string }) {
      return await db.transaction(async () => {
        const { row } = await configure(viewer, key, input.version);
        const chosen = await teams(viewer, input.teamIds);
        if (!chosen.length) throw new AppError(422, "validation_failed", "Choose at least one participating team");
        const typeId = input.typeId ?? "type-task";
        const supported = await db
          .prepare(
            "SELECT 1 FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=? AND f.key='team'",
          )
          .get(typeId);
        if (!supported) throw new AppError(422, "validation_failed", "The part type needs a team field");
        const existing = new Set(
          (
            (await db
              .prepare(
                `SELECT ${jsonExtract(db)}(t.field_values, '$.team') AS team FROM ticket_parents p JOIN tickets t ON t.id=p.child_id WHERE p.parent_id=? AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id)`,
              )
              .all(row.id)) as { team: string | null }[]
          ).map(({ team }) => team),
        );
        const missing = chosen.filter(({ id }) => !existing.has(id));
        if (!missing.length) return await service.view(viewer, key);
        const original = json<Record<string, unknown>>(row.field_values, {});
        await persist(viewer, row, original, "shared task parts");
        const created: string[] = [];
        for (const team of missing) {
          const part = await tickets.create(
            viewer,
            { spaceId: row.space_id, typeId, title: `${row.title} · ${team.name}`, parentKey: row.key },
            "shared task part",
          );
          const before = await tickets.snapshot(await tickets.byId(part.id));
          const partValues = { ...before.values, team: team.id };
          await db
            .prepare("UPDATE tickets SET field_values=?,version=version+1,updated_at=?,updated_by=? WHERE id=?")
            .run(JSON.stringify(partValues), Date.now(), viewer.id, part.id);
          await history.record(
            part.id,
            tickets.actorOf(viewer, "shared task part"),
            await history.diff(before, await tickets.snapshot(await tickets.byId(part.id))),
          );
          const blocking = (await db.prepare("SELECT id FROM link_types WHERE key='blocks'").get()) as
            | { id: string }
            | undefined;
          if (blocking)
            await db
              .prepare(
                `INSERT INTO ticket_links(id,type_id,from_id,to_id,created_by,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
              )
              .run(randomUUID(), blocking.id, part.id, row.id, viewer.id, Date.now());
          if (blocking) {
            await history.record(part.id, tickets.actorOf(viewer, "shared task dependency"), [
              { field: "links", from: null, to: { raw: row.key, text: `Блокирует ${row.key}` } },
            ]);
            await history.record(row.id, tickets.actorOf(viewer, "shared task dependency"), [
              { field: "links", from: null, to: { raw: part.key, text: `Заблокирован ${part.key}` } },
            ]);
          }
          created.push(part.id);
        }
        await tickets.rollups.recompute([row.id]);
        for (const childId of created) await notifyShared(db, row.id, "shared_child_added", viewer.id, { childId });
        return await service.view(viewer, key);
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
  app.get(
    "/api/v1/tickets/:key/shared",
    { schema: { tags: ["shared-work"], params, response } },
    async (request) => await service.view(requireAuth(request).user, (request.params as { key: string }).key),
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
      await service.update(requireAuth(request).user, (request.params as { key: string }).key, request.body as never),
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
      await service.createParts(
        requireAuth(request).user,
        (request.params as { key: string }).key,
        request.body as never,
      ),
  );
};
