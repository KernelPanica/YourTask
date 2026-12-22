import { requireAdministrator } from "../access/administrator.js";
import { accessService } from "../access/service.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { PersonRef } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import {
  createdAsTest,
  groupRows,
  idListSchema,
  idParams,
  isUniqueViolation,
  nameSchema,
  personRefSchema,
  toPersonRef,
  type PersonRefRow,
  requireVisiblePeople,
  visibleSql,
} from "./common.js";

/**
 * Колодцы и фичекоманды устроены одинаково: название, состав и «глава» —
 * лид у колодца, ПМ у фичекоманды (R-2.14, docs/adr/0008). Один код на оба справочника.
 */
interface GroupKind {
  path: string;
  tag: string;
  title: string;
  table: string;
  membersTable: string;
  groupColumn: string;
  headColumn: string;
  /** Имя поля главы в API: lead | pm. */
  head: "lead" | "pm";
}

export const GUILDS: GroupKind = {
  path: "guilds",
  tag: "guilds",
  title: "Guild",
  table: "guilds",
  membersTable: "guild_members",
  groupColumn: "guild_id",
  headColumn: "lead_id",
  head: "lead",
};

export const FEATURE_TEAMS: GroupKind = {
  path: "feature-teams",
  tag: "feature-teams",
  title: "Feature team",
  table: "feature_teams",
  membersTable: "feature_team_members",
  groupColumn: "team_id",
  headColumn: "pm_id",
  head: "pm",
};

interface GroupRow {
  id: string;
  is_game_design?: number;
  name: string;
  key: string | null;
  head_id: string | null;
}

/** Системное имя для TQL: латиница, цифры, «_» и «-», с буквы (R-5.3, docs/adr/0021). */
const KEY_PATTERN = "^[A-Za-z][A-Za-z0-9_-]{0,39}$";

type Group = { id: string; name: string; members: PersonRef[] } & Record<string, unknown>;

export function groupService(db: Database, kind: GroupKind) {
  const { table, membersTable, groupColumn, headColumn, head } = kind;

  async function hydrate(viewer: UserRow, rows: GroupRow[]): Promise<Group[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const marks = ids.map(() => "?").join(",");
    const members = (await db
      .prepare(
        `SELECT m.${groupColumn} AS "groupId", u.id, u.name, u.email, u.deactivated_at IS NOT NULL AS deactivated FROM ${membersTable} m
         JOIN users u ON u.id = m.user_id
         WHERE m.${groupColumn} IN (${marks}) AND ${visibleSql(viewer, "u.is_test")}
         ORDER BY lower(u.name)`,
      )
      .all(...ids)) as (PersonRefRow & { groupId: string })[];
    const byGroup = groupRows(members, (member) => member.groupId);
    const heads = new Map(
      (
        (await db
          .prepare(
            `SELECT id, name, email, deactivated_at IS NOT NULL AS deactivated FROM users WHERE id IN (SELECT ${headColumn} FROM ${table} WHERE id IN (${marks}))`,
          )
          .all(...ids)) as PersonRefRow[]
      ).map((person) => [person.id, toPersonRef(person)]),
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      key: row.key,
      ...(head === "lead" ? { isGameDesign: row.is_game_design === 1 } : {}),
      [head]: row.head_id ? (heads.get(row.head_id) ?? null) : null,
      members: (byGroup.get(row.id) ?? []).map(toPersonRef),
    }));
  }

  const select = `SELECT id, name, key, ${headColumn} AS head_id${head === "lead" ? ", is_game_design" : ""} FROM ${table}`;

  return {
    async list(viewer: UserRow) {
      return await hydrate(
        viewer,
        (await db.prepare(`${select} WHERE ${visibleSql(viewer)} ORDER BY lower(name)`).all()) as GroupRow[],
      );
    },
    async get(viewer: UserRow, id: string) {
      const row = (await db.prepare(`${select} WHERE id = ? AND ${visibleSql(viewer)}`).get(id)) as
        | GroupRow
        | undefined;
      if (!row) throw new AppError(404, "not_found", `${kind.title} not found`);
      return (await hydrate(viewer, [row]))[0] as Group;
    },
    async create(
      viewer: UserRow,
      input: {
        name: string;
        key?: string | null;
        headId?: string | null;
        memberIds?: string[];
        isGameDesign?: boolean;
      },
    ) {
      const id = randomUUID();
      const now = Date.now();
      const headId = input.headId ? (await requireVisiblePeople(db, viewer, [input.headId], `${head}Id`))[0] : null;
      const members = await requireVisiblePeople(db, viewer, input.memberIds ?? [], "memberIds");
      try {
        await db.transaction(async () => {
          await db
            .prepare(
              `INSERT INTO ${table} (id, name, key, ${headColumn}, is_test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(id, input.name.trim(), input.key?.trim() || null, headId ?? null, createdAsTest(viewer), now, now);
          if (head === "lead" && input.isGameDesign)
            await db.prepare("UPDATE guilds SET is_game_design=1 WHERE id=?").run(id);
          await setMembers(id, members, now);
        })();
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `${kind.title} with this name or system name already exists`);
        throw error;
      }
      return await this.get(viewer, id);
    },
    async update(
      viewer: UserRow,
      id: string,
      input: {
        name?: string;
        key?: string | null;
        headId?: string | null;
        memberIds?: string[];
        isGameDesign?: boolean;
      },
    ) {
      await this.get(viewer, id);
      const now = Date.now();
      const headId =
        input.headId === undefined || input.headId === null
          ? input.headId
          : (await requireVisiblePeople(db, viewer, [input.headId], `${head}Id`))[0];
      const members = input.memberIds
        ? await requireVisiblePeople(db, viewer, input.memberIds, "memberIds")
        : undefined;
      try {
        await db.transaction(async () => {
          const access = accessService(db);
          const admin = access.isAdmin(await access.context(viewer));
          if (!admin) {
            // Lock the assignment until the roster change commits, including on PostgreSQL.
            if (
              kind.path !== "feature-teams" ||
              input.headId !== undefined ||
              input.key !== undefined ||
              !(
                await db.prepare("UPDATE feature_teams SET updated_at=? WHERE id=? AND pm_id=?").run(now, id, viewer.id)
              ).changes
            )
              throw new AppError(403, "forbidden", "Only the current PM can edit this team");
            if (
              members?.length &&
              (await db
                .prepare(
                  "SELECT 1 FROM users u WHERE u.deactivated_at IS NOT NULL AND u.id IN (" +
                    members.map(() => "?").join(",") +
                    ") AND NOT EXISTS (SELECT 1 FROM feature_team_members m WHERE m.team_id=? AND m.user_id=u.id)",
                )
                .get(...members, id))
            )
              throw new AppError(400, "validation_failed", "Inactive team member");
          }
          if (input.name !== undefined)
            await db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(input.name.trim(), id);
          if (input.key !== undefined)
            await db.prepare(`UPDATE ${table} SET key = ? WHERE id = ?`).run(input.key?.trim() || null, id);
          if (head === "lead" && input.isGameDesign !== undefined)
            await db.prepare("UPDATE guilds SET is_game_design=? WHERE id=?").run(+input.isGameDesign, id);
          if (headId !== undefined)
            await db.prepare(`UPDATE ${table} SET ${headColumn} = ? WHERE id = ?`).run(headId, id);
          if (members) {
            // Невидимых зрителю участников (тестовых) не трогаем.
            await db
              .prepare(
                `DELETE FROM ${membersTable} WHERE ${groupColumn} = ? AND user_id IN (SELECT id FROM users WHERE ${visibleSql(viewer)})`,
              )
              .run(id);
            await setMembers(id, members, now);
          }
          if (admin) await db.prepare(`UPDATE ${table} SET updated_at = ? WHERE id = ?`).run(now, id);
        })();
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `${kind.title} with this name or system name already exists`);
        throw error;
      }
      return await this.get(viewer, id);
    },
    async remove(viewer: UserRow, id: string) {
      await this.get(viewer, id);
      await db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    },
  };

  async function setMembers(groupId: string, userIds: readonly string[], now: number) {
    const insert = db.prepare(
      `INSERT INTO ${membersTable} (${groupColumn}, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
    );
    for (const userId of userIds) await insert.run(groupId, userId, now);
  }
}

export function groupRoutes(kind: GroupKind): FastifyPluginAsync<{ db: Database }> {
  return async (app, { db }) => {
    const service = groupService(db, kind);
    const headId = `${kind.head}Id`;
    const guildProperties = kind.head === "lead" ? { isGameDesign: { type: "boolean" } } : {};
    const groupSchema = {
      type: "object",
      required: ["id", "name", kind.head, "members"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        key: { type: ["string", "null"], description: "Latin system name for TQL: team = Frogs" },
        [kind.head]: { anyOf: [personRefSchema, { type: "null" }] },
        ...guildProperties,
        members: { type: "array", items: personRefSchema },
      },
    };
    const inputProperties = {
      ...guildProperties,
      name: nameSchema,
      key: { anyOf: [{ type: "null" }, { type: "string", maxLength: 0 }, { type: "string", pattern: KEY_PATTERN }] },
      [headId]: { type: ["string", "null"], maxLength: 64 },
      memberIds: idListSchema,
    };
    const base = `/api/v1/${kind.path}`;
    const write = (body: Record<string, unknown>) => ({
      ...(kind.head === "lead" && typeof body.isGameDesign === "boolean" ? { isGameDesign: body.isGameDesign } : {}),
      ...(body.name === undefined ? {} : { name: body.name as string }),
      ...(body.key === undefined ? {} : { key: body.key as string | null }),
      ...(body[headId] === undefined ? {} : { headId: body[headId] as string | null }),
      ...(body.memberIds === undefined ? {} : { memberIds: body.memberIds as string[] }),
    });

    app.get(
      base,
      {
        schema: {
          tags: [kind.tag],
          summary: `List ${kind.path}`,
          response: {
            200: { type: "object", required: ["items"], properties: { items: { type: "array", items: groupSchema } } },
            ...problemResponses,
          },
        },
      },
      async (request) => ({ items: await service.list(requireAuth(request).user) }),
    );
    app.get(
      `${base}/:id`,
      {
        schema: {
          tags: [kind.tag],
          summary: `${kind.title} card`,
          params: idParams,
          response: { 200: groupSchema, ...problemResponses },
        },
      },
      async (request) => await service.get(requireAuth(request).user, (request.params as { id: string }).id),
    );
    app.post(
      base,
      {
        schema: {
          tags: [kind.tag],
          summary: `Create a ${kind.title.toLowerCase()} (application administrator)`,
          body: { type: "object", additionalProperties: false, required: ["name"], properties: inputProperties },
          response: { 201: groupSchema, ...problemResponses },
        },
      },
      async (request, reply) => {
        const { user } = await requireAdministrator(request, db);
        const group = await service.create(user, write(request.body as Record<string, unknown>) as { name: string });
        request.log.info({ adminId: user.id, [kind.table]: group.id }, `${kind.title} created`);
        return reply.code(201).send(group);
      },
    );
    app.patch(
      `${base}/:id`,
      {
        schema: {
          tags: [kind.tag],
          summary:
            kind.path === "feature-teams"
              ? "Update team (superadmin or current PM for name and members)"
              : "Update guild (application administrator)",
          params: idParams,
          body: { type: "object", additionalProperties: false, minProperties: 1, properties: inputProperties },
          response: { 200: groupSchema, ...problemResponses },
        },
      },
      async (request) => {
        const { user } = requireAuth(request);
        if (user.role === "superadmin" || kind.path !== "feature-teams") await requireAdministrator(request, db);
        return await service.update(
          user,
          (request.params as { id: string }).id,
          write(request.body as Record<string, unknown>),
        );
      },
    );
    app.delete(
      `${base}/:id`,
      {
        schema: {
          tags: [kind.tag],
          summary: `Delete a ${kind.title.toLowerCase()} (application administrator)`,
          params: idParams,
          response: { 204: { type: "null" }, ...problemResponses },
        },
      },
      async (request, reply) => {
        const { user } = await requireAdministrator(request, db);
        await service.remove(user, (request.params as { id: string }).id);
        return reply.code(204).send();
      },
    );
  };
}
