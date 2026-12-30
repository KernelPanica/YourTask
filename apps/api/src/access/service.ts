import { deletedSpaceIds } from "../spaces/lifecycle-state.js";
import { maskedFieldsFor } from "./field-masks.js";
import { sqlReadScope } from "./sql-read-scope.js";
import type { PermissionExplanation } from "@yourtask/contracts";
import { viewerAssignments, type AppliedGrant } from "./assignments.js";
import {
  applies,
  effectiveSpaceRights,
  archiveAuthority,
  isApplicationAdministrator,
  managesCatalogue,
  managementFor,
  policyFor,
  readPolicies,
  wholeSpace,
  type Policies,
} from "./policy.js";
import { jsonEach } from "../db/product-sql.js";
import {
  accessLevel,
  RIGHTS,
  rightAllows,
  type AccessLevel,
  type Right,
  type ScopeTicket,
  type StatusCategory,
  type Visibility,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { recordSecurityEvent } from "../security/audit.js";
import { ABSENCE_TYPE_ID, canManageAbsence } from "../tickets/absence.js";
import { json, placeholders } from "../ticket-types/common.js";

/**
 * Права и видимость (R-2.20, R-5.2, R-3.2; YT-08, docs/adr/0014). Единая проверка для всех точек API:
 * следующие карточки обязаны проверять доступ только через этот сервис.
 */

export interface ViewerContext {
  deletedSpaces?: ReadonlySet<string>;
  userId: string;
  isTest: boolean;
  superadmin: boolean;
  policies: Policies;
  claimDisabled: ReadonlySet<string>;
  grants: AppliedGrant[];
  pmTeams: Set<string>;
  /** Чем человек допускается к содержимому ограниченного тикета: person:id, team:id, guild:id. */
  allowKeys: Set<string>;
}

/** Факты о тикете, нужные правилам. */
export interface TicketFacts {
  id: string;
  spaceId: string;
  values: Record<string, unknown>;
  absentPerson: string | null | undefined;
  scope: ScopeTicket;
  /** Сам тикет и все предки. */
  lineage: Set<string>;
  restrictions: { sourceId: string; visibility: Exclude<Visibility, "open"> }[];
}

export interface TicketAccess {
  archiveAdmin?: boolean;
  level: AccessLevel;
  rights: Set<Right>;
  /** Профили зрителя у этого тикета (для маски полей). */
  profiles: Set<string>;
  editTeam?: boolean;
  firstTeam?: "all" | string[];
}

const NONE: TicketAccess = { level: "none", rights: new Set(), profiles: new Set() };
const ALL_RIGHTS = new Set<Right>(RIGHTS);

/** Человеческие объяснения отказов (R-3.3). */
const RIGHT_TEXT: Record<Right, string> = {
  view: "You cannot see this ticket",
  comment: "You cannot comment on this ticket",
  attach: "You cannot attach files to this ticket",
  archive: "You cannot archive or restore this ticket",
  close_without_completion: "You cannot close this ticket without completing the work",
  delegate: "You cannot assign roles in this space",
  manage_roles: "You cannot manage roles in this space",
  manage_types: "You cannot manage the shared ticket type catalogue",
  administer: "You cannot administer the application",
  plan: "You cannot manage milestones and sprints",
  view_absence_reason: "This absence reason is private",
  create: "You cannot create tickets here",
  edit: "You cannot edit the description or fields of this ticket",
  status: "You cannot change the status of this ticket",
  assign: "You cannot change assignments on this ticket",
  dates: "You cannot change dates on this ticket",
  move: "You cannot move this ticket in the tree",
  trash: "You cannot delete this ticket",
  visibility: "You cannot change the visibility of this ticket",
  bulk: "You cannot run bulk operations here",
  assistant: "You cannot run the assistant here",
  boards_space: "You cannot configure the boards of this space",
  boards_personal: "You cannot keep personal boards",
  configure: "You cannot configure types, statuses and fields",
  automation: "You cannot manage automation rules",
  wip_override: "You cannot override the WIP limit",
  grant: "You cannot grant rights here",
  org: "An application administrator manages spaces and team structure",
  purge: "An application administrator is required for permanent deletion",
  restore: "You cannot restore this ticket",
  export: "You do not have export permission here",
  directory: "You cannot see the people directory",
  tags: "You cannot merge or rename tags",
  frozen: "You cannot change frozen requirements",
};

export function forbidden(right: Right): AppError {
  return new AppError(403, "forbidden", RIGHT_TEXT[right]);
}

// A GET gets its own fresh user row from SessionStore. Reuse its resolved permissions
// within that one response, never for a write, a live event stream or another request.
const readContext = new WeakMap<UserRow, ViewerContext>();

export function accessService(db: Database) {
  const ids = async (sql: string, ...params: unknown[]) =>
    new Set(((await db.prepare(sql).all(...params)) as { id: string }[]).map((row) => row.id));

  async function context(viewer: UserRow): Promise<ViewerContext> {
    const snapshot = readContext.get(viewer);
    if (snapshot) return snapshot;
    const { membership, grants } = await viewerAssignments(db, viewer);
    return {
      deletedSpaces: await deletedSpaceIds(db),
      userId: viewer.id,
      isTest: viewer.isTest,
      superadmin: viewer.role === "superadmin",
      grants,
      ...(await readPolicies(db)),
      pmTeams: membership.pmTeams,
      allowKeys: new Set([
        "person:" + viewer.id,
        ...[...membership.teams].map((id) => "team:" + id),
        ...[...membership.guilds].map((id) => "guild:" + id),
      ]),
    };
  }

  function management(ctx: ViewerContext, spaceId: string) {
    if (ctx.deletedSpaces?.has(spaceId)) return managementFor([], false, spaceId);
    return managementFor(ctx.grants, ctx.superadmin, spaceId, ctx.policies.get(spaceId));
  }

  async function facts(ticketIds: readonly string[]): Promise<Map<string, TicketFacts>> {
    const result = new Map<string, TicketFacts>();
    const unique = [...new Set(ticketIds)];
    for (let index = 0; index < unique.length; index += 500) {
      const chunk = unique.slice(index, index + 500);
      const rows = (await db
        .prepare(
          `SELECT t.id, t.space_id, t.field_values, t.created_by, t.deleted_by, s.category,
                  CASE WHEN t.type_id = '${ABSENCE_TYPE_ID}' THEN
                    coalesce((SELECT user_id FROM ticket_people tp WHERE tp.ticket_id = t.id
                      AND tp.role = 'assignee' ORDER BY tp.position LIMIT 1), '')
                  END AS absent_person
           FROM tickets t JOIN scheme_statuses s ON s.id = t.status_id
           WHERE t.id IN (${placeholders(chunk)})`,
        )
        .all(...chunk)) as {
        id: string;
        space_id: string;
        field_values: string;
        created_by: string | null;
        deleted_by: string | null;
        category: StatusCategory;
        absent_person: string | null;
      }[];
      for (const row of rows) {
        const values = json<Record<string, unknown>>(row.field_values, {});
        const team = typeof values.team === "string" ? values.team : null;
        const streams = Array.isArray(values.stream)
          ? values.stream.filter((item): item is string => typeof item === "string")
          : typeof values.stream === "string"
            ? [values.stream]
            : [];
        result.set(row.id, {
          id: row.id,
          spaceId: row.space_id,
          values,
          absentPerson: row.absent_person === null ? undefined : row.absent_person || null,
          scope: { team, streams, createdBy: row.created_by, category: row.category, deletedBy: row.deleted_by },
          lineage: new Set([row.id]),
          restrictions: [],
        });
      }
      for (const link of (await db
        .prepare(
          `SELECT descendant_id AS d, ancestor_id AS a FROM ticket_closure WHERE descendant_id IN (${placeholders(chunk)})`,
        )
        .all(...chunk)) as { d: string; a: string }[]) {
        result.get(link.d)?.lineage.add(link.a);
      }
      for (const item of (await db
        .prepare(
          `WITH requested AS (SELECT value AS id FROM ${jsonEach(db)}(?))
           SELECT r.ticket_id AS t, r.source_id AS s, src.visibility AS v FROM requested
           JOIN ticket_restrictions r ON r.ticket_id = requested.id
           JOIN tickets src ON src.id = r.source_id
           UNION
           SELECT rw.ticket_id, r.source_id, src.visibility FROM requested
           JOIN ticket_rework rw ON rw.ticket_id = requested.id
           JOIN ticket_restrictions r ON r.ticket_id = rw.feature_id
           JOIN tickets src ON src.id = r.source_id`,
        )
        .all(JSON.stringify(chunk))) as { t: string; s: string; v: Exclude<Visibility, "open"> }[]) {
        result.get(item.t)?.restrictions.push({ sourceId: item.s, visibility: item.v });
      }
    }
    return result;
  }

  function placeMatches(ctx: ViewerContext, grant: AppliedGrant, ticket: TicketFacts) {
    if (!applies(grant, ticket.spaceId, ctx.policies.get(ticket.spaceId))) return false;
    if (grant.branchId && !ticket.lineage.has(grant.branchId)) return false;
    if (grant.fieldKey) {
      const value = ticket.values[grant.fieldKey];
      const list = Array.isArray(value) ? value : [value];
      if (!list.includes(grant.fieldValue)) return false;
    }
    return true;
  }

  /** Права по выдачам, без учёта видимости. */
  function grantRights(ctx: ViewerContext, ticket: TicketFacts) {
    const rights = new Set<Right>();
    const profiles = new Set<string>();
    const targets = new Set<string>();
    let anyTeam = false;
    let editTeam = false;
    let archiveAdmin = false;
    for (const grant of ctx.grants) {
      if (!placeMatches(ctx, grant, ticket)) continue;
      profiles.add(grant.profileId);
      // Never combine partial grants or branch permissions into space administration.
      if (archiveAuthority(grant, ticket.spaceId, ctx.policies.get(ticket.spaceId))) archiveAdmin = true;
      // Editing text alone must never reassign a card, including for a PM who is also a member.
      if (
        rightAllows(grant.rights, "edit", grant.scope, ticket.scope) &&
        rightAllows(grant.rights, "assign", grant.scope, ticket.scope) &&
        !grant.rights.edit?.includes("managed_team")
      )
        editTeam = true;
      // A first team is a field-only change. Never derive edit access from the proposed team.
      if (
        !ticket.scope.team &&
        ticket.absentPerson === undefined &&
        rightAllows(grant.rights, "view", grant.scope, ticket.scope)
      ) {
        if (
          !ctx.claimDisabled.has(ticket.spaceId) &&
          grant.rights.delegate?.includes("all") &&
          (grant.rights.edit?.includes("managed_team") || grant.rights.edit?.includes("team"))
        ) {
          for (const id of ctx.pmTeams) if (grant.scope.teams.has(id)) targets.add(id);
        }
        if (
          grant.rights.manage_roles?.includes("all") &&
          !ticket.scope.streams.length &&
          grant.rights.edit?.includes("stream")
        )
          anyTeam = true;
      }
      for (const right of RIGHTS) {
        if (!rights.has(right) && rightAllows(grant.rights, right, grant.scope, ticket.scope)) rights.add(right);
      }
    }
    const firstTeam = anyTeam ? ("all" as const) : targets.size ? [...targets] : undefined;
    // Older administrator profiles predate the separate archive action.
    if (archiveAdmin && rights.has("edit") && rights.has("status")) rights.add("archive");
    return { rights, profiles, firstTeam, editTeam, archiveAdmin };
  }

  async function evaluateMany(viewer: UserRow, ticketIds: readonly string[], provided?: ViewerContext) {
    const ctx = provided ?? (await context(viewer));
    const result = new Map<string, TicketAccess>();
    const all = await facts(ticketIds);
    for (const [id, fact] of all) if (ctx.deletedSpaces?.has(fact.spaceId)) all.delete(id);
    if (ctx.superadmin) {
      for (const id of all.keys())
        result.set(id, { level: "full", rights: ALL_RIGHTS, archiveAdmin: true, profiles: new Set(), editTeam: true });
      return result;
    }
    // Источники ограничений: допуск по списку или по праву «менять видимость» в источнике.
    const sourceIds = new Set<string>();
    for (const item of all.values()) for (const restriction of item.restrictions) sourceIds.add(restriction.sourceId);
    const sources = await facts([...sourceIds].filter((id) => !all.has(id)));
    for (const [id, item] of all) sources.set(id, item);
    const allowed = new Map<string, Set<string>>();
    if (sourceIds.size) {
      for (const row of (await db
        .prepare(
          `SELECT ticket_id AS t, subject_kind || ':' || subject_id AS k FROM ticket_visibility_allow WHERE ticket_id IN (${placeholders([...sourceIds])})`,
        )
        .all(...sourceIds)) as { t: string; k: string }[]) {
        allowed.set(row.t, (allowed.get(row.t) ?? new Set()).add(row.k));
      }
    }
    const exemptCache = new Map<string, boolean>();
    const exempt = (sourceId: string) => {
      const cached = exemptCache.get(sourceId);
      if (cached !== undefined) return cached;
      const keys = allowed.get(sourceId);
      const source = sources.get(sourceId);
      const value =
        Boolean(keys && [...keys].some((key) => ctx.allowKeys.has(key))) ||
        Boolean(source && grantRights(ctx, source).rights.has("visibility"));
      exemptCache.set(sourceId, value);
      return value;
    };
    for (const [id, item] of all) {
      const { rights, profiles, firstTeam, editTeam, archiveAdmin } = grantRights(ctx, item);
      if (!rights.has("view")) {
        result.set(id, NONE);
        continue;
      }
      const level = accessLevel(
        id,
        item.restrictions.map((restriction) => ({ ...restriction, exempt: exempt(restriction.sourceId) })),
      );
      if (level === "full" && item.absentPerson !== undefined) {
        const managed = item.absentPerson && (await canManageAbsence(db, viewer, item.absentPerson, ctx.grants));
        rights.delete("assign");
        // Being the subject or manager narrows the available actions. It never grants
        // access the person's roles do not carry (in particular, a reader stays read-only).
        if (!managed) {
          rights.delete("edit");
          rights.delete("dates");
          rights.delete("status");
          rights.delete("move");
          rights.delete("trash");
          rights.delete("archive");
        }
      }
      if (!rights.has("status")) rights.delete("close_without_completion");
      result.set(
        id,
        level === "full"
          ? {
              level,
              rights,
              profiles,
              archiveAdmin,
              editTeam: editTeam && item.absentPerson === undefined,
              ...(firstTeam ? { firstTeam } : {}),
            }
          : { level, rights: new Set(), profiles },
      );
    }
    return result;
  }

  const service = {
    isPmOnlySpace: async (id: string) => (await policyFor(db, id)) === "pm",
    isRestrictedSpace: async (id: string) => (await policyFor(db, id)) !== "open",
    management,
    isAdmin(ctx: ViewerContext) {
      return ctx.superadmin || ctx.grants.some(isApplicationAdministrator);
    },
    managesTypes(ctx: ViewerContext) {
      return (
        ctx.superadmin ||
        ctx.grants.some(
          (g) => managesCatalogue(g) && (g.spaceId === null || applies(g, g.spaceId, ctx.policies.get(g.spaceId))),
        )
      );
    },
    context,
    async checkWorkspace(viewer: UserRow, cacheForRead: boolean, hideResource: boolean) {
      const ctx = await context(viewer);
      if (!(await service.hasWorkspaceAccess(viewer, ctx))) {
        if (hideResource) throw new AppError(404, "not_found", "Resource not found");
        throw forbidden("view");
      }
      if (cacheForRead) readContext.set(viewer, ctx);
    },
    facts,
    evaluateMany,
    async explain(viewer: UserRow, id: string, right: Right, archived = false) {
      const ctx = await context(viewer);
      const effective = await service.evaluate(viewer, id, ctx);
      const ticket = (await facts([id])).get(id);
      const allowed = effective.rights.has(right);
      const result: Omit<PermissionExplanation, "grants"> & { grantIds: string[] } = {
        allowed,
        level: effective.level,
        grantIds: [],
        roleNames: [],
        reasons: [],
        suggestRole: false,
      };
      if (!ticket) return result;
      if (archived && (right === "status" || right === "close_without_completion") && effective.level === "full") {
        result.allowed = false;
        result.reasons.push("archived");
        return result;
      }
      if (ctx.superadmin) {
        result.reasons.push("superadmin");
        return result;
      }
      for (const grant of ctx.grants) {
        if (
          allowed &&
          placeMatches(ctx, grant, ticket) &&
          rightAllows(grant.rights, right, grant.scope, ticket.scope)
        ) {
          result.grantIds.push(grant.grantId);
          if (!result.roleNames.includes(grant.profileName)) result.roleNames.push(grant.profileName);
        }
      }
      if (effective.level !== "full")
        result.reasons.push(grantRights(ctx, ticket).rights.has("view") ? "visibility" : "noView");
      else if (
        ticket.absentPerson !== undefined &&
        (["assign", "edit", "dates", "status"].includes(right) || (!allowed && ["move", "trash"].includes(right)))
      )
        result.reasons.push("absence");
      else if (!allowed) result.reasons.push("noGrant");
      result.suggestRole =
        !archived &&
        !ticket.restrictions.length &&
        ticket.absentPerson === undefined &&
        !allowed &&
        (result.reasons.includes("noGrant") || result.reasons.includes("noView"));
      return result;
    },
    canPlan(ctx: ViewerContext, spaceId?: string): boolean {
      if (spaceId && ctx.deletedSpaces?.has(spaceId)) return false;
      return (
        ctx.superadmin ||
        ctx.grants.some(
          (g) =>
            g.rights.plan?.includes("all") &&
            !g.fieldKey &&
            !g.branchId &&
            (spaceId ? wholeSpace(g, spaceId, ctx.policies.get(spaceId)) : g.spaceId === null),
        )
      );
    },
    /** Milestone changes require planning access in the source ticket's effective scope. */
    async canManageMilestone(viewer: UserRow, ticketId: string, provided?: ViewerContext): Promise<boolean> {
      const ctx = provided ?? (await context(viewer));
      if (ctx.superadmin) return true;
      const ticket = (await facts([ticketId])).get(ticketId);
      if (!ticket || (await evaluateMany(viewer, [ticketId], ctx)).get(ticketId)?.level !== "full") return false;
      return ctx.grants.some(
        (grant) =>
          grant.rights.plan?.includes("all") &&
          placeMatches(ctx, grant, ticket) &&
          rightAllows(grant.rights, "edit", grant.scope, ticket.scope),
      );
    },
    sqlReadScope: (ctx: ViewerContext, queriedFields: ReadonlySet<string>, fullOnly: boolean, coalesce = false) =>
      sqlReadScope(db, ctx, queriedFields, fullOnly, coalesce),
    /** A conservative proof for SQL pagination; page items still use evaluateMany for their rights. */
    async canReadAll(ctx: ViewerContext, queriedFields: ReadonlySet<string>): Promise<boolean> {
      if (ctx.superadmin) return true;
      if (ctx.policies.size) return false;
      const universal = ctx.grants.filter(
        (grant) => !grant.branchId && !grant.fieldKey && grant.rights.view?.includes("all"),
      );
      if (!universal.some((grant) => !grant.spaceId)) {
        const spaces = universal.map((grant) => grant.spaceId);
        if (
          await db
            .prepare(
              `SELECT 1 FROM spaces s WHERE s.id NOT IN (SELECT value FROM ${jsonEach(db)}(?))
          AND EXISTS (SELECT 1 FROM tickets t WHERE t.space_id = s.id) LIMIT 1`,
            )
            .get(JSON.stringify(spaces))
        )
          return false;
      }
      // Rework restrictions refer to these same sources. Any restriction disables the shortcut.
      if (await db.prepare("SELECT 1 FROM ticket_restrictions LIMIT 1").get()) return false;
      if (queriedFields.size) {
        const profiles = [...new Set(ctx.grants.map((grant) => grant.profileId))];
        const masks = (await db
          .prepare(
            `SELECT f.key FROM field_masks m JOIN ticket_fields f ON f.id = m.field_id
           WHERE m.profile_id IN (SELECT value FROM ${jsonEach(db)}(?))`,
          )
          .all(JSON.stringify(profiles))) as { key: string }[];
        if (masks.some(({ key }) => queriedFields.has(key))) return false;
      }
      return true;
    },
    async evaluate(viewer: UserRow, ticketId: string, ctx?: ViewerContext): Promise<TicketAccess> {
      return (await evaluateMany(viewer, [ticketId], ctx)).get(ticketId) ?? NONE;
    },

    canDelegate(ctx: ViewerContext, spaceId: string): boolean {
      return !ctx.superadmin && management(ctx, spaceId).canManage;
    },
    /** A null result means an independent role permits ordinary creation in the space. */
    creationTeams(ctx: ViewerContext, spaceId: string): string[] | null {
      if (ctx.deletedSpaces?.has(spaceId)) return [];
      if (ctx.superadmin) return null;
      const managed = new Set<string>();
      for (const grant of ctx.grants) {
        if (!wholeSpace(grant, spaceId, ctx.policies.get(spaceId)) || !grant.rights.create?.length) continue;
        if (!grant.rights.create.every((scope) => scope === "managed_team")) return null;
        for (const id of ctx.pmTeams) if (grant.scope.teams.has(id)) managed.add(id);
      }
      return [...managed];
    },
    async spaceRights(viewer: UserRow, spaceId: string, provided?: ViewerContext): Promise<Set<Right>> {
      const ctx = provided ?? (await context(viewer));
      if (ctx.deletedSpaces?.has(spaceId)) return new Set<Right>();
      const rights = effectiveSpaceRights(ctx.grants, ctx.superadmin, spaceId, ctx.policies.get(spaceId));
      if (rights.create?.includes("managed_team") && service.creationTeams(ctx, spaceId)?.length === 0)
        delete rights.create;
      return new Set(RIGHTS.filter((right) => rights[right]?.length));
    },

    async hasWorkspaceAccess(viewer: UserRow, ctx: ViewerContext) {
      if (service.isAdmin(ctx)) return true;
      const visible = await service.visibleSpaceIds(viewer, ctx);
      return visible === "all" || visible.size > 0;
    },

    /** Пространства, где зритель видит хотя бы часть тикетов. */
    async visibleSpaceIds(viewer: UserRow, provided?: ViewerContext): Promise<Set<string> | "all"> {
      const ctx = provided ?? (await context(viewer));
      if (ctx.superadmin)
        return ctx.deletedSpaces?.size
          ? await ids(
              "SELECT s.id FROM spaces s WHERE NOT EXISTS(SELECT 1 FROM space_lifecycle sl WHERE sl.space_id=s.id AND sl.deleted_at IS NOT NULL)",
            )
          : "all";
      const result = new Set<string>();
      for (const grant of ctx.grants) {
        if (!grant.rights.view?.length) continue;
        if (!grant.spaceId && !grant.branchId) {
          if (!ctx.policies.size && !ctx.deletedSpaces?.size) return "all";
          for (const id of await ids("SELECT id FROM spaces")) if (!ctx.policies.has(id)) result.add(id);
          continue;
        }
        if (grant.spaceId) result.add(grant.spaceId);
        else if (grant.branchId) {
          const branch = (await db.prepare("SELECT space_id FROM tickets WHERE id = ?").get(grant.branchId)) as
            | { space_id: string }
            | undefined;
          if (branch) result.add(branch.space_id);
        }
      }
      for (const id of ctx.policies.keys())
        if (!ctx.grants.some((g) => applies(g, id, ctx.policies.get(id)) && g.rights.view?.length)) result.delete(id);
      for (const id of ctx.deletedSpaces ?? []) result.delete(id);
      return result;
    },

    /**
     * Скрытые маской поля (R-2.20): поле скрыто, если его скрывают все профили зрителя у тикета.
     * Суперадмин видит всё.
     */
    maskedFieldsFor: (profilesByKey: Map<string, Set<string>>) => maskedFieldsFor(db, profilesByKey),
    async maskedFields(profiles: Set<string>): Promise<Set<string>> {
      return (await maskedFieldsFor(db, new Map([["single", profiles]]))).get("single")!;
    },

    /**
     * Пересчитывает действующие ограничения видимости для тикетов и всех их потомков:
     * явная своя видимость важнее унаследованной, иначе — ограничения всех родителей.
     */
    async refreshRestrictions(rootIds: readonly string[], topo: (ids: string[]) => Promise<string[]>) {
      if (rootIds.length === 0) return;
      const subtree = [
        ...new Set(
          (
            (await db
              .prepare(
                `SELECT DISTINCT descendant_id AS id FROM ticket_closure WHERE ancestor_id IN (${placeholders([...rootIds])})`,
              )
              .all(...rootIds)) as { id: string }[]
          ).map((row) => row.id),
        ),
        ...rootIds,
      ];
      const inSet = new Set(subtree);
      const own = new Map(
        (
          (await db
            .prepare(`SELECT id, visibility FROM tickets WHERE id IN (${placeholders(subtree)})`)
            .all(...subtree)) as {
            id: string;
            visibility: Visibility | null;
          }[]
        ).map((row) => [row.id, row.visibility]),
      );
      const computed = new Map<string, string[]>();
      const parentsOf = db.prepare("SELECT parent_id AS id FROM ticket_parents WHERE child_id = ?");
      const existing = db.prepare("SELECT source_id AS id FROM ticket_restrictions WHERE ticket_id = ?");
      const remove = db.prepare("DELETE FROM ticket_restrictions WHERE ticket_id = ?");
      const insert = db.prepare(
        `INSERT INTO ticket_restrictions (ticket_id, source_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
      );
      for (const id of await topo(subtree)) {
        const visibility = own.get(id) ?? null;
        let list: string[];
        if (visibility === "open") list = [];
        else if (visibility) list = [id];
        else {
          const set = new Set<string>();
          for (const parent of (await parentsOf.all(id)) as { id: string }[]) {
            const fromParent = inSet.has(parent.id)
              ? (computed.get(parent.id) ?? [])
              : ((await existing.all(parent.id)) as { id: string }[]).map((row) => row.id);
            for (const source of fromParent) set.add(source);
          }
          list = [...set];
        }
        computed.set(id, list);
        await remove.run(id);
        for (const source of list) await insert.run(id, source);
      }
    },

    /** Журнал безопасности (R-3.2): только дописывается. */
    async log(actor: UserRow, action: string, detail: Record<string, unknown>) {
      await recordSecurityEvent(db, actor, action, detail);
    },
  };
  return service;
}

export type AccessService = ReturnType<typeof accessService>;
