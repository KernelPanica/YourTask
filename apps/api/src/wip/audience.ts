import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";

/** Overload details remain private when responsibility changes after queueing. */
export async function canSeeOverload(
  db: Database,
  viewer: UserRow,
  personId: string | undefined,
  teamId?: string,
): Promise<boolean> {
  if (!personId) return false;
  if (personId === viewer.id) return true;
  if (teamId)
    return Boolean(
      await db
        .prepare(
          `SELECT 1 FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE m.user_id=? AND t.pm_id=? AND t.id=?`,
        )
        .get(personId, viewer.id, teamId),
    );
  return Boolean(
    await db
      .prepare(
        `SELECT 1 FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE m.user_id=? AND t.pm_id=?
    UNION SELECT 1 FROM guild_members m JOIN guilds g ON g.id=m.guild_id WHERE m.user_id=? AND g.lead_id=?`,
      )
      .get(personId, viewer.id, personId, viewer.id),
  );
}
