import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  roleRank,
  type ProfileRights,
  type DirectoryRole,
  type RolePerson,
  type RoleDirectory,
  type RoleChange,
  type RoleDestination,
  type SpacePolicy,
} from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { json } from "../ticket-types/common.js";
import { assignments, memberships, subjectGrants } from "./assignments.js";
import {
  applies,
  effectiveSpaceRights,
  profileCapabilities,
  highestRank,
  canChangePerson,
  issuer,
  managementFor,
  mayAssign,
  wholeSpace,
  workingRights,
} from "./policy.js";
import { accessService, forbidden } from "./service.js";

export interface RoleDraft {
  name: string;
  rights: ProfileRights;
}
interface RoleRow {
  id: string;
  key: string;
  name: string;
  rights: string;
  home_space_id: string | null;
  base_rank: number;
  is_system: number;
}
interface PersonRow {
  id: string;
  name: string;
  login: string | null;
  deactivated_at: number | null;
  role: string;
}

const unique = (ids: string[]) => [...new Set(ids)].sort();
const stale = () =>
  new AppError(409, "conflict", "Access settings have changed. Refresh and review the current roles.");
export async function lockAssignments(db: Database) {
  // Serialize read/compare/write across processes, even for an empty initial assignment.
  if (isPostgresDatabase(db)) await db.prepare("SELECT pg_advisory_xact_lock(1498696531, 1413567322)").get();
}

export function roleDirectory(db: Database) {
  const access = accessService(db);

  async function administrators(viewer: UserRow) {
    const rows = (await db
      .prepare(
        `SELECT g.subject_id,g.id FROM access_grants g JOIN access_profiles p ON g.profile_id=p.id
       WHERE p.is_system=1 AND p.base_rank=80 AND g.subject_kind='person' AND g.space_id IS NULL
          AND g.branch_id IS NULL AND g.field_key IS NULL AND ${visibleSql(viewer, "g.is_test")}`,
      )
      .all()) as { subject_id: string; id: string }[];
    const byUser = new Map<string, string[]>();
    for (const row of rows) byUser.set(row.subject_id, [...(byUser.get(row.subject_id) ?? []), row.id]);
    return byUser;
  }
  function canAssignAdministrator(viewer: UserRow, person: PersonRow, assigned: boolean) {
    return (
      viewer.role === "superadmin" &&
      viewer.id !== person.id &&
      person.role !== "superadmin" &&
      (person.deactivated_at === null || assigned)
    );
  }
  async function setAdministrator(viewer: UserRow, userId: string, expected: boolean, enabled: boolean) {
    if (viewer.role !== "superadmin") throw forbidden("administer");
    await db
      .transaction(async () => {
        await lockAssignments(db);
        const person = (await db
          .prepare(`SELECT id,deactivated_at,role FROM users WHERE id=? AND ${visibleSql(viewer)}`)
          .get(userId)) as PersonRow | undefined;
        const grants = (await administrators(viewer)).get(userId) ?? [];
        if (!person || !canAssignAdministrator(viewer, person, grants.length > 0)) throw forbidden("administer");
        if (expected !== Boolean(grants.length)) throw stale();
        if (expected === enabled) return;
        if (enabled) {
          const { id } = (await db
            .prepare("SELECT id FROM access_profiles WHERE is_system=1 AND base_rank=80")
            .get()) as { id: string };
          await db
            .prepare(
              `INSERT INTO access_grants(id,subject_kind,subject_id,profile_id,issued_as,is_test,created_by,created_at)
          VALUES (?,'person',?,?,'admin',?,?,?)`,
            )
            .run(randomUUID(), userId, id, +viewer.isTest, viewer.id, Date.now());
        } else {
          for (const grantId of grants) await db.prepare("DELETE FROM access_grants WHERE id=?").run(grantId);
        }
        await access.log(viewer, "administrator.change", { userId, enabled });
      })
      .immediate();
  }

  // Request-scoped snapshot. Fetch the shared inputs once, including for a
  // multi-space preview or update. Writes always re-evaluate them under lock.
  async function load(viewer: UserRow, userId?: string) {
    const spaces = (await db
      .prepare(`SELECT id,access_policy,pm_claim_unassigned FROM spaces WHERE ${visibleSql(viewer)}`)
      .all()) as {
      id: string;
      access_policy: SpacePolicy;
      pm_claim_unassigned: number;
    }[];
    const members = await memberships(db);
    const grants = await assignments(db, viewer.isTest);
    const viewerGrants = subjectGrants(grants, viewer.id, members(viewer.id));
    const permitted = new Map(
      spaces.map(({ id, access_policy, pm_claim_unassigned }) => [
        id,
        {
          policy: access_policy,
          pmClaimUnassigned: Boolean(pm_claim_unassigned),
          manager: managementFor(viewerGrants, viewer.role === "superadmin", id, access_policy),
        },
      ]),
    );
    if (![...permitted.values()].some((entry) => entry.manager.canManage)) throw forbidden("grant");
    const roles = (await db
      .prepare(
        `SELECT id,key,name,rights,base_rank,home_space_id,is_system FROM access_profiles
      WHERE ${visibleSql(viewer)} ORDER BY lower(name),id`,
      )
      .all()) as RoleRow[];
    const admins = await administrators(viewer);
    const users = (await db
      .prepare(
        `SELECT u.id,u.name,p.username AS login,u.role,u.deactivated_at FROM users u
      LEFT JOIN catalog_profiles p ON p.user_id=u.id WHERE ${visibleSql(viewer, "u.is_test")}
      ${userId ? "AND u.id=?" : ""} ORDER BY lower(u.name),u.id`,
      )
      .all(...(userId ? [userId] : []))) as PersonRow[];
    const branchIds = unique(
      grants.flatMap((g) =>
        g.branchId && g.branchSpaceId && permitted.get(g.branchSpaceId)?.manager.canManage ? [g.branchId] : [],
      ),
    );
    if (branchIds.length && viewer.role !== "superadmin") {
      const readable = await access.evaluateMany(viewer, branchIds);
      for (const grant of grants)
        if (grant.branchId && readable.get(grant.branchId)?.level !== "full") grant.branchKey = null;
    }
    return { permitted, roles, users, members, grants, admins };
  }
  type Source = Awaited<ReturnType<typeof load>>;
  function project(viewer: UserRow, spaceId: string, source: Source) {
    const rule = source.permitted.get(spaceId);
    if (!rule) throw new AppError(404, "not_found", "Space not found");
    const { policy, manager } = rule;
    if (!manager.canManage) throw forbidden("grant");
    const { members, users, admins } = source;
    const profiles = source.roles.filter((role) => role.home_space_id === null || role.home_space_id === spaceId);
    const all = source.grants.filter((g) => wholeSpace(g, spaceId, policy));
    const filtered = source.grants.filter(
      (g) =>
        applies(g, spaceId, policy) && (!!g.fieldKey || !!g.branchId) && (!g.branchId || g.branchSpaceId === spaceId),
    );
    const roles: DirectoryRole[] = profiles
      .map((p) => {
        const rights = json<ProfileRights>(p.rights, {});
        const custom = p.home_space_id === spaceId;
        return {
          id: p.id,
          key: p.is_system && p.key.startsWith("system:") ? p.key.split(":")[1]! : p.key,
          system: Boolean(p.is_system),
          name: p.name,
          rights: profileCapabilities(rights, p.is_system ? p.key : null),
          rank: roleRank(rights, p.base_rank),
          canAssign: mayAssign(manager, rights, p.base_rank, policy),
          canEdit: custom && manager.canDesign && workingRights(rights),
          canDelete: false,
          custom,
          count: 0,
        };
      })
      .sort((a, b) => b.rank - a.rank);
    const byId = new Map(roles.map((role) => [role.id, role]));
    const people: RolePerson[] = users.map((person) => {
      const held = subjectGrants(all, person.id, members(person.id));
      const direct = held.filter((g) => g.spaceId === spaceId && g.subjectKind === "person");
      const inherited = held.filter((g) => g.spaceId !== spaceId || g.subjectKind !== "person").map((g) => g.profileId);
      const limited = subjectGrants(filtered, person.id, members(person.id));
      const system = person.role === "superadmin";
      if (system) inherited.push(...profiles.filter((p) => p.base_rank === 90).map((p) => p.id));
      for (const id of new Set([...direct.map((g) => g.profileId), ...inherited, ...limited.map((g) => g.profileId)])) {
        const role = byId.get(id);
        if (role) role.count++;
      }
      const canManage = canChangePerson(manager, person.id === viewer.id, highestRank([...held, ...limited], system));
      const scoped = limited.map((g) => {
        const personal = g.subjectKind === "person";
        const global = !g.spaceId && !g.branchId;
        return {
          grantId: g.grantId,
          roleId: g.profileId,
          branchKey: g.branchKey ?? null,
          fieldKey: g.fieldKey,
          fieldValueName: g.fieldValueName ?? null,
          personal,
          ...(global ? { global: true } : {}),
          ...(g.branchId && !g.branchKey ? { restrictedBranch: true } : {}),
          canRevoke: personal && !global && canManage && !manager.limited && Boolean(byId.get(g.profileId)?.canAssign),
        };
      });
      const locked = direct.filter(
        (g) => !byId.get(g.profileId)?.canAssign || (manager.limited && g.issuedAs !== "pm"),
      );
      return {
        id: person.id,
        name: person.name,
        login: person.login ?? "",
        active: person.deactivated_at === null,
        administrator: admins.has(person.id),
        canAssignAdministrator: canAssignAdministrator(viewer, person, admins.has(person.id)),
        canManage,
        ...(scoped.length ? { scoped } : {}),
        roleIds: unique(direct.map((g) => g.profileId)),
        inheritedIds: unique(inherited),
        lockedIds: unique(locked.map((g) => g.profileId)),
        rights: effectiveSpaceRights(held, system, spaceId, policy),
      };
    });
    for (const role of roles) {
      // Editing a shared role also changes its holders. Respect the same hierarchy as direct grants.
      if (
        role.canEdit &&
        people.some(
          (p) =>
            !p.canManage &&
            (p.roleIds.includes(role.id) ||
              p.inheritedIds.includes(role.id) ||
              p.scoped?.some((g) => g.roleId === role.id)),
        )
      )
        role.canEdit = false;
      role.canDelete = role.canEdit && role.count === 0;
    }
    const directory: RoleDirectory = {
      spaceId,
      pmClaimUnassigned: rule.pmClaimUnassigned,
      roles,
      people,
      canDesign: manager.canDesign,
      canAssignAdmin: manager.system,
    };
    return { directory, manager, policy, all };
  }

  async function snapshot(viewer: UserRow, spaceId: string) {
    return project(viewer, spaceId, await load(viewer));
  }

  async function eligible(viewer: UserRow, userId: string): Promise<RoleDestination[]> {
    const source = await load(viewer, userId);
    const items: RoleDestination[] = [];
    for (const [spaceId, { manager }] of source.permitted) {
      if (!manager.canManage) continue;
      const { directory } = project(viewer, spaceId, source);
      const person = directory.people[0];
      if (!person?.active || !person.canManage) continue;
      const assignableIds = directory.roles.filter((r) => !r.custom && r.canAssign).map((r) => r.id);
      if (assignableIds.length)
        items.push({ spaceId, roleIds: person.roleIds, inheritedIds: person.inheritedIds, assignableIds });
    }
    return items;
  }

  async function apply(viewer: UserRow, changes: RoleChange[]) {
    await db
      .transaction(async () => {
        await lockAssignments(db);
        const source = await load(viewer);
        const snapshots = new Map<string, ReturnType<typeof project>>();
        const seen = new Set<string>();
        for (const { spaceId, userId, expected, roleIds } of changes) {
          const key = JSON.stringify([spaceId, userId]);
          if (seen.has(key)) throw new AppError(400, "validation_failed", "Duplicate user in a space");
          seen.add(key);
          const info = snapshots.get(spaceId) ?? project(viewer, spaceId, source);
          snapshots.set(spaceId, info);
          const { manager, policy, directory, all } = info;
          const person = directory.people.find((p) => p.id === userId);
          if (!person?.canManage) throw forbidden("grant");
          if (!isDeepStrictEqual(unique(expected), person.roleIds)) throw stale();
          const removed = person.roleIds.filter((id) => !roleIds.includes(id));
          const added = roleIds.filter((id) => !person.roleIds.includes(id));
          if ((!person.active && added.length) || removed.some((id) => person.lockedIds.includes(id)))
            throw forbidden("grant");
          if (added.some((id) => !directory.roles.find((r) => r.id === id)?.canAssign)) throw forbidden("grant");
          for (const grant of all) {
            if (
              grant.subjectKind === "person" &&
              grant.subjectId === userId &&
              grant.spaceId === spaceId &&
              removed.includes(grant.profileId)
            ) {
              await db.prepare("DELETE FROM access_grants WHERE id=?").run(grant.grantId);
            }
          }
          for (const id of added) {
            await db
              .prepare(
                `INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,issued_as,is_test,created_by,created_at)
            VALUES (?,'person',?,?,?,?,?,?,?)`,
              )
              .run(randomUUID(), userId, spaceId, id, issuer(manager, policy), +viewer.isTest, viewer.id, Date.now());
          }
          if (added.length || removed.length)
            await access.log(viewer, "roles.change", { spaceId, userId, added, removed });
        }
      })
      .immediate();
  }

  async function design(
    viewer: UserRow,
    spaceId: string,
    id: string | null,
    draft?: RoleDraft,
    expected?: RoleDraft,
    assignTo?: Pick<RoleChange, "userId" | "expected">,
  ) {
    return await db
      .transaction(async () => {
        await lockAssignments(db);
        const { directory } = await snapshot(viewer, spaceId);
        if (!directory.canDesign) throw forbidden("manage_roles");
        const current = id ? directory.roles.find((r) => r.id === id) : null;
        if (id && !current?.canEdit) throw forbidden("manage_roles");
        if (!draft) {
          if (!id || (await db.prepare("SELECT 1 FROM access_grants WHERE profile_id=? LIMIT 1").get(id)))
            throw new AppError(409, "conflict", "Remove existing assignments before deleting this role");
          await db.prepare("DELETE FROM access_profiles WHERE id=? AND home_space_id=?").run(id, spaceId);
          await access.log(viewer, "role.delete", { id, spaceId });
          return;
        }
        if (!workingRights(draft.rights)) throw forbidden("manage_roles");
        const name = draft.name.trim();
        if (!name) throw new AppError(400, "validation_failed", "A role needs a name");
        if (directory.roles.some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase()))
          throw new AppError(409, "conflict", "Role name already exists");
        if (current) {
          if (expected?.name !== current.name || !isDeepStrictEqual(current.rights, expected.rights)) throw stale();
          await db
            .prepare("UPDATE access_profiles SET name=?,rights=?,updated_at=? WHERE id=? AND home_space_id=?")
            .run(name, JSON.stringify(draft.rights), Date.now(), current.id, spaceId);
          await access.log(viewer, "role.update", { id, spaceId, name, before: current.rights, after: draft.rights });
          return current.id;
        }
        const roleId = randomUUID(),
          now = Date.now();
        await db
          .prepare(
            `INSERT INTO access_profiles(id,key,name,rights,home_space_id,is_system,is_test,created_at,updated_at)
        VALUES (?,?,?,?,?,0,?,?,?)`,
          )
          .run(roleId, "local_" + roleId, name, JSON.stringify(draft.rights), spaceId, +viewer.isTest, now, now);
        await access.log(viewer, "role.create", { id: roleId, spaceId, name, rights: draft.rights });
        if (assignTo) {
          // Use the ordinary hierarchy and optimistic concurrency check. The new
          // definition is rolled back with its assignment on any error.
          await apply(viewer, [
            { spaceId, userId: assignTo.userId, expected: assignTo.expected, roleIds: [...assignTo.expected, roleId] },
          ]);
        }
        return roleId;
      })
      .immediate();
  }

  async function setPmClaim(viewer: UserRow, spaceId: string, expected: boolean, enabled: boolean) {
    await db
      .transaction(async () => {
        await lockAssignments(db);
        const { directory } = await snapshot(viewer, spaceId);
        if (!directory.canDesign) throw forbidden("manage_roles");
        if (directory.pmClaimUnassigned !== expected) throw stale();
        if (enabled === expected) return;
        await db.prepare("UPDATE spaces SET pm_claim_unassigned=? WHERE id=?").run(+enabled, spaceId);
        await access.log(viewer, "space.pm_claim_unassigned", { spaceId, previous: expected, enabled });
      })
      .immediate();
  }
  async function setPolicy(viewer: UserRow, spaceId: string, policy: SpacePolicy, expected?: SpacePolicy) {
    if (viewer.role !== "superadmin") throw forbidden("grant");
    await db
      .transaction(async () => {
        await lockAssignments(db);
        const { policy: previous } = await snapshot(viewer, spaceId);
        if (expected !== undefined && previous !== expected) throw stale();
        if (previous === policy) return;
        await db.prepare("UPDATE spaces SET access_policy=? WHERE id=?").run(policy, spaceId);
        await access.log(viewer, "space.policy", { spaceId, previous, policy });
      })
      .immediate();
  }
  return {
    get: async (viewer: UserRow, spaceId: string) => (await snapshot(viewer, spaceId)).directory,
    eligible,
    apply,
    design,
    setPmClaim,
    setPolicy,
    setAdministrator,
  };
}
