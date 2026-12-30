import type { ProfileRights, ScopeContext, SubjectKind } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { json } from "../ticket-types/common.js";
import type { Issuer, PolicyGrant } from "./policy.js";

export interface Assignment extends PolicyGrant {
  grantId: string;
  branchKey?: string | null;
  branchSpaceId?: string | null;
  fieldValueName?: string | null;
  profileId: string;
  profileName: string;
  subjectId: string | null;
  isTest: boolean;
}
export interface Membership {
  teams: Set<string>;
  guilds: Set<string>;
  pmTeams: Set<string>;
  leadGuilds: Set<string>;
}
export type AppliedGrant = Assignment & { scope: ScopeContext };

export const scopeJoins = `LEFT JOIN tickets b ON b.id = g.branch_id
           LEFT JOIN feature_teams vft ON vft.id = g.field_value
           LEFT JOIN guilds vgu ON vgu.id = g.field_value
           LEFT JOIN dimension_options vo ON vo.id = g.field_value`;
export const scopeFieldName = "coalesce(vft.name, vgu.name, vo.label)";

export async function assignments(db: Database, includeTest: boolean, filter?: string | { personalInSpace: string }) {
  // Directory rows need display names for branches and dimensions. Access checks and
  // a project's current roster only need the matching grants and the common policy.
  const scope =
    typeof filter === "string"
      ? "AND (g.subject_kind <> 'person' OR g.subject_id = ?)"
      : filter
        ? "AND g.subject_kind='person' AND g.space_id=?"
        : "";
  const args = filter === undefined ? [] : [typeof filter === "string" ? filter : filter.personalInSpace];
  const rows = (await db
    .prepare(
      `SELECT g.id, g.subject_kind, g.subject_id, g.space_id, g.branch_id, g.field_key, g.field_value,
    g.profile_id,p.name AS profile_name, g.issued_as, g.is_test, p.rights, p.base_rank
    ${filter === undefined ? `, b.key AS branch_key,b.space_id AS branch_space_id,${scopeFieldName} AS field_value_name` : ""}
    FROM access_grants g JOIN access_profiles p ON p.id=g.profile_id
    ${filter === undefined ? scopeJoins : ""}
    WHERE (p.home_space_id IS NULL OR p.home_space_id=g.space_id)
    ${scope}
    ${includeTest ? "" : "AND g.is_test=0 AND p.is_test=0"}`,
    )
    .all(...args)) as {
    id: string;
    subject_kind: SubjectKind;
    subject_id: string | null;
    space_id: string | null;
    branch_id: string | null;
    field_key: string | null;
    field_value: string | null;
    branch_key?: string | null;
    branch_space_id?: string | null;
    field_value_name?: string | null;
    profile_id: string;
    profile_name: string;
    issued_as: Issuer;
    is_test: number;
    rights: string;
    base_rank: number;
  }[];
  const byProfile = new Map<string, ProfileRights>();
  return rows.map((row): Assignment => {
    let rights = byProfile.get(row.profile_id);
    if (!rights) {
      rights = json<ProfileRights>(row.rights, {});
      byProfile.set(row.profile_id, rights);
    }
    return {
      grantId: row.id,
      branchKey: row.branch_key ?? null,
      branchSpaceId: row.branch_space_id ?? null,
      fieldValueName: row.field_value_name ?? null,
      subjectKind: row.subject_kind,
      subjectId: row.subject_id,
      spaceId: row.space_id,
      branchId: row.branch_id,
      fieldKey: row.field_key,
      fieldValue: row.field_value,
      profileId: row.profile_id,
      profileName: row.profile_name,
      issuedAs: row.issued_as,
      isTest: !!row.is_test,
      baseRank: row.base_rank,
      rights,
    };
  });
}

// Read the four membership sources in one round trip. The role editor uses the same
// resolver as ticket authorization, and doesn't issue one set of queries per person.
export async function memberships(db: Database, userId?: string) {
  const rows = (await db
    .prepare(
      `SELECT * FROM (
    SELECT user_id,team_id AS group_id,'teams' AS kind FROM feature_team_members
    UNION ALL SELECT user_id,guild_id,'guilds' FROM guild_members
    UNION ALL SELECT pm_id,id,'pmTeams' FROM feature_teams WHERE pm_id IS NOT NULL
    UNION ALL SELECT lead_id,id,'leadGuilds' FROM guilds WHERE lead_id IS NOT NULL
    ) AS membership ${userId ? "WHERE user_id=?" : ""}`,
    )
    .all(...(userId ? [userId] : []))) as {
    user_id: string;
    group_id: string;
    kind: keyof Membership;
  }[];
  const map = new Map<string, Membership>();
  const get = (id: string) => {
    let m = map.get(id);
    if (!m) {
      m = { teams: new Set(), guilds: new Set(), pmTeams: new Set(), leadGuilds: new Set() };
      map.set(id, m);
    }
    return m;
  };
  for (const row of rows) {
    const m = get(row.user_id);
    m[row.kind].add(row.group_id);
    if (row.kind === "pmTeams") m.teams.add(row.group_id);
    if (row.kind === "leadGuilds") m.guilds.add(row.group_id);
  }
  return get;
}

export async function viewerAssignments(db: Database, viewer: { id: string; isTest: boolean }) {
  const membership = (await memberships(db, viewer.id))(viewer.id);
  const grants = subjectGrants(await assignments(db, viewer.isTest, viewer.id), viewer.id, membership);
  return { membership, grants };
}

export function subjectGrants(all: readonly Assignment[], userId: string, m: Membership): AppliedGrant[] {
  const result: AppliedGrant[] = [];
  for (const entry of all) {
    let { teams, guilds } = m;
    const { subjectId: id, subjectKind: kind } = entry;
    if (kind === "person" && id !== userId) continue;
    if (kind === "team_pm" || kind === "team") {
      const source = kind === "team_pm" ? m.pmTeams : teams;
      if (!source.size || (id && !source.has(id))) continue;
      teams = id ? new Set([id]) : source;
    }
    if (kind === "guild_lead" || kind === "guild") {
      const source = kind === "guild_lead" ? m.leadGuilds : guilds;
      if (!source.size || (id && !source.has(id))) continue;
      guilds = id ? new Set([id]) : source;
    }
    result.push({ ...entry, scope: { userId, teams, pmTeams: m.pmTeams, guilds } });
  }
  return result;
}
