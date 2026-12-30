import { scopeJoins, scopeFieldName } from "./assignments.js";
import { registerRoleRoutes } from "./role-routes.js";
import { lockAssignments, roleDirectory } from "./directory.js";
import { isManager, mayAssign, profileCapabilities, workingRights } from "./policy.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  hasManagementAuthority,
  requiresWholeSpace,
  RIGHT_SCOPES,
  RIGHTS,
  SUBJECT_KINDS,
  type AccessGrant,
  type AccessGrantInput,
  type AccessProfile,
  type ProfileRights,
  type SecurityEvent,
  type SubjectKind,
} from "@yourtask/contracts";
import { eq } from "drizzle-orm";
import { users } from "../db/schema.js";
import { orm } from "../db/index.js";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, requireSuperadmin, type Auth, type UserRow } from "../auth/sessions.js";
import { idParams, isUniqueViolation, nameSchema } from "../directory/common.js";
import { json, systemKey } from "../ticket-types/common.js";
import { accessService, forbidden } from "./service.js";

/**
 * API прав (R-2.20, R-5.2; YT-08, docs/adr/0014): профили и конструктор, выдачи «кто × где × профиль»,
 * маска полей, журнал безопасности.
 */
const rightsSchema = {
  type: "object",
  additionalProperties: false,
  properties: Object.fromEntries(
    RIGHTS.map((right) => [
      right,
      {
        type: "array",
        maxItems: RIGHT_SCOPES.length,
        uniqueItems: true,
        items: { type: "string", enum: RIGHT_SCOPES },
      },
    ]),
  ),
} as const;

const profileSchema = {
  type: "object",
  required: ["id", "key", "name", "rights", "system", "grants"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    rights: rightsSchema,
    system: { type: "boolean" },
    baseRank: { type: "integer" },
    grants: { type: "integer" },
  },
} as const;

const looseObject = { type: "object", additionalProperties: true } as const;

const grantBody = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "place", "profileId"],
  properties: {
    subject: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "id"],
      properties: {
        kind: { type: "string", enum: SUBJECT_KINDS },
        id: { anyOf: [{ type: "null" }, { type: "string", maxLength: 64 }] },
      },
    },
    place: {
      type: "object",
      additionalProperties: false,
      required: ["spaceId", "branchKey", "fieldKey", "fieldValue"],
      properties: {
        spaceId: { anyOf: [{ type: "null" }, { type: "string", maxLength: 64 }] },
        branchKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
        fieldKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 60 }] },
        fieldValue: { anyOf: [{ type: "null" }, { type: "string", maxLength: 120 }] },
      },
    },
    profileId: { type: "string", maxLength: 64 },
  },
} as const;

interface ProfileRow {
  id: string;
  key: string;
  name: string;
  rights: string;
  is_system: number;
  base_rank: number;
  grants: number;
}

interface GrantRow {
  id: string;
  subject_kind: SubjectKind;
  subject_id: string | null;
  subject_name: string | null;
  space_id: string | null;
  space_name: string | null;
  branch_key: string | null;
  branch_title: string | null;
  field_key: string | null;
  field_value: string | null;
  field_value_name: string | null;
  profile_id: string;
  profile_name: string;
  created_at: number;
}

export const accessRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const access = accessService(db);
  registerRoleRoutes(app, db);
  const directory = roleDirectory(db);

  const testScope = (viewer: UserRow, column: string) => (viewer.isTest ? "1 = 1" : `${column} = 0`);

  async function profiles(viewer: UserRow, where = "1 = 1", ...params: unknown[]): Promise<AccessProfile[]> {
    return (
      (await db
        .prepare(
          `SELECT p.id, p.key, p.name, p.rights, p.is_system,p.base_rank,
             (SELECT count(*) FROM access_grants g WHERE g.profile_id = p.id) AS grants
           FROM access_profiles p WHERE ${testScope(viewer, "p.is_test")} AND p.home_space_id IS NULL AND ${where}
           ORDER BY p.is_system DESC, p.created_at, lower(p.name)`,
        )
        .all(...params)) as ProfileRow[]
    ).map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      rights: profileCapabilities(json<ProfileRights>(row.rights, {}), row.is_system === 1 ? row.key : null),
      system: row.is_system === 1,
      baseRank: row.base_rank,
      grants: row.grants,
    }));
  }

  async function profile(viewer: UserRow, id: string) {
    const found = (await profiles(viewer, "p.id = ?", id))[0];
    if (!found) throw new AppError(404, "not_found", "Profile not found");
    return found;
  }

  /** Пустые списки областей не храним: право без областей — нет права. */
  const cleanRights = (rights: ProfileRights): ProfileRights =>
    Object.fromEntries(Object.entries(rights).filter(([, scopes]) => scopes?.length)) as ProfileRights;

  async function grants(viewer: UserRow, where = "1 = 1", ...params: unknown[]): Promise<AccessGrant[]> {
    return (
      (await db
        .prepare(
          `SELECT g.id, g.subject_kind, g.subject_id,
             CASE g.subject_kind WHEN 'person' THEN u.name WHEN 'team' THEN ft.name WHEN 'team_pm' THEN ft.name
               WHEN 'guild' THEN gu.name WHEN 'guild_lead' THEN gu.name END AS subject_name,
             g.space_id, s.name AS space_name, b.key AS branch_key, b.title AS branch_title,
             g.field_key, g.field_value, coalesce(${scopeFieldName}, g.field_value) AS field_value_name,
             g.profile_id, p.name AS profile_name, g.created_at
           FROM access_grants g JOIN access_profiles p ON p.id = g.profile_id
           LEFT JOIN users u ON u.id = g.subject_id
           LEFT JOIN feature_teams ft ON ft.id = g.subject_id
           LEFT JOIN guilds gu ON gu.id = g.subject_id
           LEFT JOIN spaces s ON s.id = g.space_id
           ${scopeJoins}
           WHERE ${testScope(viewer, "g.is_test")} AND ${where}
           ORDER BY lower(s.name), g.created_at, g.id`,
        )
        .all(...params)) as GrantRow[]
    ).map((row) => ({
      id: row.id,
      subject: { kind: row.subject_kind, id: row.subject_id, name: row.subject_name },
      place: {
        spaceId: row.space_id,
        spaceName: row.space_name,
        branchKey: row.branch_key,
        branchTitle: row.branch_title,
        fieldKey: row.field_key,
        fieldValue: row.field_value,
        fieldValueName: row.field_value_name,
      },
      profileId: row.profile_id,
      profileName: row.profile_name,
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }

  // Old integrations use this endpoint for individual and filtered assignments.
  const pmGrantScope = "g.issued_as='pm' AND g.subject_kind='person' AND g.branch_id IS NULL AND g.field_key IS NULL";
  async function requireGrantRight(
    request: FastifyRequest,
    spaceId: string | null,
  ): Promise<Auth & { pmLimited?: boolean }> {
    const auth = requireAuth(request);
    if (auth.user.role === "superadmin") return requireSuperadmin(request);
    if (!spaceId) throw forbidden("grant");
    const role = access.management(await access.context(auth.user), spaceId);
    if (!role.canManage) throw forbidden("grant");
    return { ...auth, pmLimited: role.limited };
  }

  app.get<{ Querystring: { spaceId?: string; userId: string; key: string; right: (typeof RIGHTS)[number] } }>(
    "/api/v1/access/explain",
    {
      schema: {
        tags: ["access"],
        summary: "Explain a card permission within a managed space",
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["userId", "key", "right"],
          properties: {
            spaceId: { type: "string", minLength: 1, maxLength: 160 },
            userId: { type: "string", minLength: 1, maxLength: 64 },
            key: { type: "string", minLength: 1, maxLength: 40 },
            right: { type: "string", enum: RIGHTS },
          },
        },
        response: { 200: looseObject, ...problemResponses },
      },
    },
    async (request) => {
      const { userId, key, right, spaceId } = request.query;
      const { user } = await requireGrantRight(request, spaceId ?? null);
      const target = await orm(db).select().from(users).where(eq(users.id, userId)).get();
      const row = (await db
        .prepare("SELECT id,space_id,is_test,archived_at FROM tickets WHERE key = ? AND deleted_at IS NULL")
        .get(key.trim().toUpperCase())) as
        | { id: string; space_id: string; is_test: number; archived_at: number | null }
        | undefined;
      if (
        !target ||
        target.deactivatedAt !== null ||
        (!user.isTest && target.isTest) ||
        !row ||
        (spaceId !== undefined && row.space_id !== spaceId) ||
        (row.is_test && (!user.isTest || !target.isTest)) ||
        (user.role !== "superadmin" && (await access.evaluate(user, row.id)).level !== "full")
      )
        throw new AppError(404, "not_found", "Active user or ticket not found");
      const { grantIds, ...result } = await access.explain(target, row.id, right, row.archived_at !== null);
      // Only role names belong in the scoped view. Branch titles can be private.
      if (spaceId) return { ...result, grants: [] };
      const ids = new Set(grantIds);
      return { ...result, grants: ids.size ? (await grants(user)).filter((g) => ids.has(g.id)) : [] };
    },
  );

  // ---- профили ----

  app.get(
    "/api/v1/access/profiles",
    {
      schema: {
        tags: ["access"],
        summary: "Rights profiles: standard and custom installation roles",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: profileSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({ items: await profiles(requireAuth(request).user) }),
  );

  app.post(
    "/api/v1/access/profiles",
    {
      schema: {
        tags: ["access"],
        summary: "Build a profile in the constructor or copy one (superadmin)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "rights"],
          properties: { name: nameSchema, key: { type: "string", maxLength: 60 }, rights: rightsSchema },
        },
        response: { 201: profileSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const body = request.body as { name: string; key?: string; rights: ProfileRights };
      const id = randomUUID();
      const key = systemKey(body.name, body.key, "profile");
      const now = Date.now();
      try {
        await db.transaction(async () => {
          await db
            .prepare(
              "INSERT INTO access_profiles (id, key, name, rights, is_system, is_test, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
            )
            .run(id, key, body.name.trim(), JSON.stringify(cleanRights(body.rights)), user.isTest ? 1 : 0, now, now);
          await access.log(user, "profile.create", { id, name: body.name, rights: body.rights });
        })();
      } catch (error) {
        if (isUniqueViolation(error)) throw new AppError(409, "conflict", `Profile key "${key}" is already used`);
        throw error;
      }
      return reply.code(201).send(await profile(user, id));
    },
  );

  app.patch(
    "/api/v1/access/profiles/:id",
    {
      schema: {
        tags: ["access"],
        summary: "Change a custom global profile (superadmin)",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: { name: nameSchema, rights: rightsSchema },
        },
        response: { 200: profileSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      const current = await profile(user, id);
      if (current.system)
        throw new AppError(409, "conflict", "Starter roles are read-only. Create a custom role instead.");
      const body = request.body as { name?: string; rights?: ProfileRights };
      await db.transaction(async () => {
        await db
          .prepare("UPDATE access_profiles SET name = ?, rights = ?, updated_at = ? WHERE id = ?")
          .run(
            body.name?.trim() ?? current.name,
            JSON.stringify(body.rights ? cleanRights(body.rights) : current.rights),
            Date.now(),
            id,
          );
        await access.log(user, "profile.update", { id, before: current.rights, after: body.rights ?? current.rights });
      })();
      return await profile(user, id);
    },
  );

  app.delete(
    "/api/v1/access/profiles/:id",
    {
      schema: {
        tags: ["access"],
        summary: "Delete a profile built in the constructor that nobody uses (superadmin)",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const current = await profile(user, (request.params as { id: string }).id);
      if (current.system) throw new AppError(409, "conflict", "Starter roles are read-only");
      if (current.grants > 0) {
        throw new AppError(409, "conflict", `The profile is used in ${current.grants} grant(s): remove them first`);
      }
      await db.transaction(async () => {
        await db.prepare("DELETE FROM access_profiles WHERE id = ?").run(current.id);
        await access.log(user, "profile.delete", { id: current.id, name: current.name });
      })();
      return reply.code(204).send();
    },
  );

  // ---- выдачи ----

  async function assignable(user: UserRow, spaceId: string | null) {
    const manager = user.role === "superadmin" ? null : access.management(await access.context(user), spaceId!);
    return (p: AccessProfile) =>
      p.baseRank !== 90 &&
      (manager ? mayAssign(manager, p.rights, p.baseRank ?? 30) : !spaceId || !p.rights.administer?.length);
  }

  app.get(
    "/api/v1/access/grants",
    {
      schema: {
        tags: ["access"],
        summary: "Grants «who × where × profile»: all (superadmin) or of one space (its admins)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { spaceId: { type: "string", maxLength: 64 } },
        },
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              pmLimited: { type: "boolean" },
              assignableProfileIds: { type: "array", items: { type: "string" } },
              items: { type: "array", items: looseObject },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { spaceId } = request.query as { spaceId?: string };
      const { user, pmLimited } = await requireGrantRight(request, spaceId ?? null);
      if (pmLimited)
        return {
          pmLimited: true,
          assignableProfileIds: (await profiles(user)).filter(await assignable(user, spaceId!)).map((p) => p.id),
          items: await grants(user, "g.space_id = ? AND " + pmGrantScope, spaceId),
        };
      return {
        assignableProfileIds: (await profiles(user)).filter(await assignable(user, spaceId ?? null)).map((p) => p.id),
        items: spaceId
          ? await grants(
              user,
              "(g.space_id = ? OR g.branch_id IN (SELECT id FROM tickets WHERE space_id = ?))",
              spaceId,
              spaceId,
            )
          : await grants(user),
      };
    },
  );

  app.post(
    "/api/v1/access/grants",
    {
      schema: {
        tags: ["access"],
        summary: "Grant a profile: who × where. Management roles remain assigned to the person until revoked",
        body: grantBody,
        response: { 201: looseObject, ...problemResponses },
      },
    },
    async (request, reply) => {
      const created = await db
        .transaction(async () => {
          await lockAssignments(db);
          const input = request.body as AccessGrantInput;
          const branch = input.place.branchKey
            ? ((await db
                .prepare("SELECT id, space_id FROM tickets WHERE key = ?")
                .get(input.place.branchKey.toUpperCase())) as { id: string; space_id: string } | undefined)
            : null;
          if (input.place.branchKey && !branch) {
            throw new AppError(400, "validation_failed", "Unknown branch", [
              { field: "place.branchKey", message: "no ticket with this key" },
            ]);
          }
          const spaceId = input.place.spaceId ?? branch?.space_id ?? null;
          const { user, pmLimited } = await requireGrantRight(request, spaceId);
          if (
            pmLimited &&
            (input.subject.kind !== "person" ||
              !input.subject.id ||
              !input.place.spaceId ||
              input.place.branchKey !== null ||
              input.place.fieldKey !== null ||
              input.place.fieldValue !== null ||
              !(await db
                .prepare(`SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL AND ${testScope(user, "is_test")}`)
                .get(input.subject.id)))
          )
            throw forbidden("grant");
          if (branch && input.place.spaceId && branch.space_id !== input.place.spaceId) {
            throw new AppError(400, "validation_failed", "The branch is in another space", [
              { field: "place.branchKey", message: "choose a ticket of this space" },
            ]);
          }
          if (
            input.place.spaceId &&
            !(await db.prepare("SELECT 1 FROM spaces WHERE id = ?").get(input.place.spaceId))
          ) {
            throw new AppError(400, "validation_failed", "Unknown space", [
              { field: "place.spaceId", message: "not found" },
            ]);
          }
          const subjectTable: Partial<Record<SubjectKind, string>> = {
            person: "users",
            team: "feature_teams",
            team_pm: "feature_teams",
            guild: "guilds",
            guild_lead: "guilds",
          };
          const table = subjectTable[input.subject.kind];
          if (input.subject.kind === "everyone" && input.subject.id) {
            throw new AppError(400, "validation_failed", "«Everyone» has no id", [
              { field: "subject.id", message: "must be null" },
            ]);
          }
          if (["person", "team", "guild"].includes(input.subject.kind) && !input.subject.id) {
            throw new AppError(400, "validation_failed", "Choose whom to grant", [
              { field: "subject.id", message: "required" },
            ]);
          }
          if (
            table &&
            input.subject.id &&
            !(await db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(input.subject.id))
          ) {
            throw new AppError(400, "validation_failed", "Unknown person or group", [
              { field: "subject.id", message: "not found" },
            ]);
          }
          if ((input.place.fieldKey === null) !== (input.place.fieldValue === null)) {
            throw new AppError(400, "validation_failed", "A dimension place needs both the field and the value", [
              { field: "place.fieldValue", message: "fill in both or none" },
            ]);
          }
          if (
            input.place.fieldKey &&
            !(await db.prepare("SELECT 1 FROM ticket_fields WHERE key = ?").get(input.place.fieldKey))
          ) {
            throw new AppError(400, "validation_failed", "Unknown field", [
              { field: "place.fieldKey", message: "not found" },
            ]);
          }
          const selectedProfile = await profile(user, input.profileId);
          if (
            (input.subject.kind === "team_pm" || input.subject.kind === "guild_lead") &&
            hasManagementAuthority(selectedProfile.rights, selectedProfile.baseRank)
          ) {
            throw new AppError(400, "validation_failed", "Assign management roles directly to a person", [
              { field: "subject.kind", message: "management roles cannot follow a group head" },
            ]);
          }
          const protectedSpace = !!spaceId && (await access.isRestrictedSpace(spaceId));
          if (
            protectedSpace &&
            (user.role !== "superadmin" ||
              input.subject.kind !== "person" ||
              !input.subject.id ||
              !input.place.spaceId ||
              ((await access.isPmOnlySpace(spaceId)) && !isManager(selectedProfile.rights)))
          )
            throw new AppError(
              403,
              "forbidden",
              "Restricted space requires an explicit personal grant from a system superadmin",
            );
          if (pmLimited && !workingRights(selectedProfile.rights)) throw forbidden("grant");
          if (
            selectedProfile.baseRank !== 90 &&
            selectedProfile.rights.administer?.length &&
            (user.role !== "superadmin" ||
              input.subject.kind !== "person" ||
              spaceId ||
              input.place.fieldKey ||
              input.place.branchKey)
          )
            throw forbidden("grant");
          if (user.role !== "superadmin") {
            if (!spaceId || input.subject.kind !== "person" || !input.subject.id) throw forbidden("grant");
            const subject = (await directory.get(user, spaceId)).people.find((p) => p.id === input.subject.id);
            if (!subject?.canManage || !subject.active) throw forbidden("grant");
          }
          if (
            requiresWholeSpace(selectedProfile.rights) &&
            (!input.place.spaceId || input.place.branchKey || input.place.fieldKey)
          ) {
            throw new AppError(400, "validation_failed", "Choose one whole space for its administrator", [
              { field: "place.spaceId", message: "one space without branch or field filters is required" },
            ]);
          }
          if (selectedProfile.baseRank === 90) {
            throw new AppError(
              400,
              "validation_failed",
              "The global superadmin role is managed by YourSpace SSO with MFA, not by profile grants",
              [{ field: "profileId", message: "reserved for the SSO role; choose a rights profile" }],
            );
          }
          if (!pmLimited && !(await assignable(user, spaceId))(selectedProfile))
            throw new AppError(403, "forbidden", "You cannot grant rights beyond your own space permissions");
          const id = randomUUID();
          await db
            .prepare(
              `INSERT INTO access_grants (id, subject_kind, subject_id, space_id, branch_id, field_key, field_value, profile_id, is_test, created_by, created_at, issued_as)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              id,
              input.subject.kind,
              input.subject.id,
              input.place.spaceId,
              branch?.id ?? null,
              input.place.fieldKey,
              input.place.fieldValue,
              input.profileId,
              user.isTest ? 1 : 0,
              user.id,
              Date.now(),
              protectedSpace ? "protected" : pmLimited ? "pm" : "admin",
            );
          await access.log(user, "grant.create", { id, ...input });
          return (await grants(user, "g.id = ?", id))[0];
        })
        .immediate();
      return reply.code(201).send(created);
    },
  );

  app.delete(
    "/api/v1/access/grants/:id",
    {
      schema: {
        tags: ["access"],
        summary: "Take a grant back",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await db
        .transaction(async () => {
          await lockAssignments(db);
          const row = (await db
            .prepare(
              "SELECT g.id, g.subject_kind, g.subject_id, g.profile_id, coalesce(g.space_id, t.space_id) AS space_id FROM access_grants g LEFT JOIN tickets t ON t.id = g.branch_id WHERE g.id = ?",
            )
            .get(id)) as
            | {
                id: string;
                space_id: string | null;
                subject_kind: string;
                subject_id: string | null;
                profile_id: string;
              }
            | undefined;
          if (!row) throw new AppError(404, "not_found", "Grant not found");
          const { user, pmLimited } = await requireGrantRight(request, row.space_id);
          if (
            pmLimited &&
            !(await db
              .prepare(
                `SELECT 1 FROM access_grants g WHERE g.id=? AND g.space_id=? AND ${testScope(user, "g.is_test")} AND ${pmGrantScope}`,
              )
              .get(id, row.space_id))
          )
            throw forbidden("grant");
          if (user.role !== "superadmin") {
            if (!row.space_id || row.subject_kind !== "person" || !row.subject_id) throw forbidden("grant");
            const current = await directory.get(user, row.space_id);
            const subject = current.people.find((p) => p.id === row.subject_id);
            if (!subject?.canManage || !current.roles.find((r) => r.id === row.profile_id)?.canAssign)
              throw forbidden("grant");
          }
          await db.prepare("DELETE FROM access_grants WHERE id = ?").run(id);
          await access.log(user, "grant.delete", { id });
        })
        .immediate();
      return reply.code(204).send();
    },
  );

  // ---- маска полей ----

  app.get(
    "/api/v1/access/masks",
    {
      schema: {
        tags: ["access"],
        summary: "Field masks: which profiles do not see which fields",
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              items: {
                type: "array",
                items: {
                  type: "object",
                  required: ["fieldId", "profileIds"],
                  properties: { fieldId: { type: "string" }, profileIds: { type: "array", items: { type: "string" } } },
                },
              },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      requireAuth(request);
      const map = new Map<string, string[]>();
      for (const row of (await db.prepare("SELECT field_id, profile_id FROM field_masks").all()) as {
        field_id: string;
        profile_id: string;
      }[]) {
        map.set(row.field_id, [...(map.get(row.field_id) ?? []), row.profile_id]);
      }
      return { items: [...map].map(([fieldId, profileIds]) => ({ fieldId, profileIds })) };
    },
  );

  app.put(
    "/api/v1/access/masks/:id",
    {
      schema: {
        tags: ["access"],
        summary: "Hide a field from profiles (superadmin). A viewer sees the field if any of their profiles does",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["profileIds"],
          properties: { profileIds: { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } } },
        },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      const { profileIds } = request.body as { profileIds: string[] };
      if (!(await db.prepare("SELECT 1 FROM ticket_fields WHERE id = ?").get(id)))
        throw new AppError(404, "not_found", "Field not found");
      for (const profileId of profileIds) await profile(user, profileId);
      await db.transaction(async () => {
        await db.prepare("DELETE FROM field_masks WHERE field_id = ?").run(id);
        const insert = db.prepare(
          `INSERT INTO field_masks (field_id, profile_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        );
        for (const profileId of profileIds) await insert.run(id, profileId);
        await access.log(user, "mask.update", { fieldId: id, profileIds });
      })();
      return reply.code(204).send();
    },
  );

  // ---- журнал безопасности ----

  app.get(
    "/api/v1/access/log",
    {
      schema: {
        tags: ["access"],
        summary: "Security log: grants, visibility and exports (superadmin)",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: looseObject } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      requireSuperadmin(request);
      const items = (
        (await db
          .prepare("SELECT id, at, actor_name, action, detail FROM security_events ORDER BY at DESC LIMIT 300")
          .all()) as {
          id: string;
          at: number;
          actor_name: string;
          action: string;
          detail: string;
        }[]
      ).map(
        (row): SecurityEvent => ({
          id: row.id,
          at: new Date(row.at).toISOString(),
          actorName: row.actor_name,
          action: row.action,
          detail: json<Record<string, unknown>>(row.detail, {}),
        }),
      );
      return { items };
    },
  );
};
