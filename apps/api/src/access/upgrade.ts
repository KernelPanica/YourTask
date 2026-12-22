import type { Database } from "../db/index.js";
import { freezeLegacyReadScopes } from "../api-keys/scope.js";

/** Only the first startup after upgrading reads the old installation's allow lists.
 * Subsequent decisions use persisted policies. A failed import must stop startup. */
export async function importLegacySpacePolicies(db: Database, source: NodeJS.ProcessEnv = process.env) {
  const split = (name: string) =>
    new Set(
      (source[name] ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    );
  await db.transaction(async () => {
    const claimed = await db
      .prepare("UPDATE access_bootstrap SET imported_at=? WHERE id=1 AND imported_at IS NULL")
      .run(Date.now());
    if (claimed.changes) {
      const direct = split("YOURTASK_SUPERADMIN_SPACE_IDS"),
        pm = split("YOURTASK_PM_SPACE_IDS");
      for (const id of new Set([...direct, ...pm])) {
        if (
          !(await db.prepare("UPDATE spaces SET access_policy=? WHERE id=?").run(pm.has(id) ? "pm" : "direct", id))
            .changes
        )
          throw new Error(
            "Cannot import access policy for unknown space. Check the original space IDs before upgrading.",
          );
        if (pm.has(id))
          await db
            .prepare(
              "UPDATE access_grants SET issued_as='protected' WHERE space_id=? AND subject_kind='person' AND profile_id IN (SELECT id FROM access_profiles WHERE is_system=1 AND key='team_pm')",
            )
            .run(id);
      }
      for (const id of split("YOURTASK_RETAINED_GRANT_IDS")) {
        await db
          .prepare(
            "UPDATE access_grants SET issued_as='protected' WHERE id=? AND subject_kind='person' AND space_id IN (SELECT id FROM spaces WHERE access_policy='direct')",
          )
          .run(id);
      }
    }
    const managers = await db
      .prepare("UPDATE access_bootstrap SET managers_imported_at=? WHERE id=1 AND managers_imported_at IS NULL")
      .run(Date.now());
    if (managers.changes) await freezeManagerGrants(db);
    await freezeLegacyReadScopes(db);
  })();
}

// A legacy grant describes the current manager of one group or of any group.
// Preserve the people and original scope, not a rule that promotes future heads.
// Only direct grants applied in protected spaces before the upgrade.
async function freezeManagerGrants(db: Database) {
  const automated = `subject_kind IN ('team_pm','guild_lead') AND profile_id IN
    (SELECT id FROM access_profiles WHERE is_system=1 AND key IN ('team_pm','guild_lead'))`;
  const newId = db.dialect === "postgres" ? "gen_random_uuid()::text" : "lower(hex(randomblob(16)))";
  await db
    .prepare(
      `
    WITH heads(kind,group_id,user_id) AS (
      SELECT 'team_pm',id,pm_id FROM feature_teams WHERE pm_id IS NOT NULL
      UNION ALL SELECT 'guild_lead',id,lead_id FROM guilds WHERE lead_id IS NOT NULL
    ), candidates AS (
      SELECT h.user_id, s.id AS space_id,g.profile_id,g.branch_id,g.field_key,g.field_value,
        u.is_test,g.created_by,g.created_at,
        row_number() OVER (
          PARTITION BY h.user_id,s.id,g.profile_id,g.branch_id,g.field_key,g.field_value
          ORDER BY g.created_at,g.id
        ) AS position
      FROM (SELECT * FROM access_grants WHERE ${automated}) g
      JOIN heads h ON h.kind=g.subject_kind AND (g.subject_id IS NULL OR g.subject_id=h.group_id)
      JOIN users u ON u.id=h.user_id AND u.deactivated_at IS NULL
      JOIN spaces s ON (g.space_id IS NULL OR g.space_id=s.id) AND s.access_policy='open'
      WHERE (u.is_test=1 OR (g.is_test=0 AND s.is_test=0))
        AND (g.branch_id IS NULL OR g.space_id IS NOT NULL OR EXISTS (SELECT 1 FROM tickets b WHERE b.id=g.branch_id AND b.space_id=s.id))
    )
    INSERT INTO access_grants
      (id,subject_kind,subject_id,space_id,profile_id,branch_id,field_key,field_value,is_test,created_by,created_at,issued_as)
    SELECT ${newId},'person',c.user_id,c.space_id,c.profile_id,c.branch_id,c.field_key,c.field_value,
      c.is_test,c.created_by,c.created_at,'admin' FROM candidates c
    WHERE c.position=1 AND NOT EXISTS (
      SELECT 1 FROM access_grants p WHERE p.subject_kind='person' AND p.subject_id=c.user_id
      AND p.space_id=c.space_id AND p.profile_id=c.profile_id AND (p.is_test=0 OR c.is_test=1)
      AND p.branch_id IS NOT DISTINCT FROM c.branch_id AND p.field_key IS NOT DISTINCT FROM c.field_key
      AND p.field_value IS NOT DISTINCT FROM c.field_value
    )`,
    )
    .run();
  await db.prepare(`DELETE FROM access_grants WHERE ${automated}`).run();
}
