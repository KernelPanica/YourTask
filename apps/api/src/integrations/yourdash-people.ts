import type { GroupRef, YourDashPeopleResponse, YourDashPerson } from "@yourtask/contracts";
import type { Database } from "../db/index.js";

interface PersonRow {
  id: string;
  subject: string;
  name: string;
  wipLimit: number | null;
}

type MembershipRow = GroupRef & { userId: string };

/**
 * Projects the current delegated viewer's directory scope. A verified YourSpace subject is
 * required; roles and assertion claims never widen PM/lead relationships here.
 */
export async function listYourDashPeople(db: Database, viewerSubject: string): Promise<YourDashPeopleResponse | null> {
  // Keep viewer resolution, membership visibility and projection in the same database snapshot.
  return await db.transaction(async () => {
    const viewer = (await db
      .prepare(
        `SELECT id FROM users
      WHERE yourspace_subject = ? AND trim(yourspace_subject) <> ''
      AND is_test = 0 AND deactivated_at IS NULL`,
      )
      .get(viewerSubject)) as { id: string } | undefined;
    if (!viewer) return null;
    const viewerId = viewer.id;

    const rows = (await db
      .prepare(
        `SELECT u.id, u.yourspace_subject AS subject, u.name, u.wip_limit AS "wipLimit"
      FROM users u
      WHERE u.is_test = 0 AND u.deactivated_at IS NULL
      AND u.yourspace_subject IS NOT NULL AND trim(u.yourspace_subject) <> ''
      AND (u.id = ? OR EXISTS (
        SELECT 1 FROM feature_team_members m JOIN feature_teams g ON g.id = m.team_id
        WHERE m.user_id = u.id AND g.pm_id = ? AND g.is_test = 0
      ) OR EXISTS (
        SELECT 1 FROM guild_members m JOIN guilds g ON g.id = m.guild_id
        WHERE m.user_id = u.id AND g.lead_id = ? AND g.is_test = 0
      )) ORDER BY lower(u.name), u.id`,
      )
      .all(viewerId, viewerId, viewerId)) as PersonRow[];

    async function groupsOf(
      table: "feature_teams" | "guilds",
      members: "feature_team_members" | "guild_members",
      groupColumn: "team_id" | "guild_id",
      managerColumn: "pm_id" | "lead_id",
    ) {
      const memberships = (await db
        .prepare(
          `SELECT * FROM (
        SELECT m.user_id AS "userId", g.id, g.name
        FROM ${members} m JOIN ${table} g ON g.id = m.${groupColumn}
        WHERE g.is_test = 0 AND (g.${managerColumn} = ? OR m.user_id = ?)
        UNION
        SELECT g.${managerColumn} AS "userId", g.id, g.name
        FROM ${table} g WHERE g.is_test = 0 AND g.${managerColumn} = ?
        ) visible_groups ORDER BY lower(name), id`,
        )
        .all(viewerId, viewerId, viewerId)) as MembershipRow[];
      const groups = new Map<string, GroupRef[]>();
      for (const { userId, id, name } of memberships) {
        const refs = groups.get(userId) ?? [];
        refs.push({ id, name });
        groups.set(userId, refs);
      }
      return groups;
    }

    const teams = await groupsOf("feature_teams", "feature_team_members", "team_id", "pm_id");
    const guilds = await groupsOf("guilds", "guild_members", "guild_id", "lead_id");
    // The catalog subject is unique, and EXISTS keeps multi-group membership to one person row.
    const items: YourDashPerson[] = rows.map((row) => ({
      ...row,
      teams: teams.get(row.id) ?? [],
      guilds: guilds.get(row.id) ?? [],
    }));
    return { items };
  })();
}
