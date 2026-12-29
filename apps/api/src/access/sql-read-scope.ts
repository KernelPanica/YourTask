import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { DESCRIPTION_SECTIONS } from "./field-masks.js";
import { wholeSpace } from "./policy.js";
import type { ViewerContext } from "./service.js";

/** Exact SQL visibility for grants whose view/visibility scopes are whole spaces.
 * Scoped roles and queried masks retain the ordinary evaluator. Restrictions stay
 * in the actual page/count query, so a concurrent restriction is never proved away.
 */
export async function sqlReadScope(
  db: Database,
  ctx: ViewerContext,
  queriedFields: ReadonlySet<string>,
  fullOnly: boolean,
  coalesce = false,
) {
  if (ctx.superadmin)
    return {
      sql: "NOT EXISTS (SELECT 1 FROM space_lifecycle sl WHERE sl.space_id=t.space_id AND sl.deleted_at IS NOT NULL)",
      params: [] as unknown[],
    };
  for (const grant of ctx.grants) {
    for (const right of ["view", "visibility"] as const) {
      const scopes = grant.rights[right];
      if (
        scopes?.length &&
        (grant.branchId !== null ||
          grant.fieldKey !== null ||
          grant.fieldValue !== null ||
          scopes.some((scope) => scope !== "all"))
      )
        return null;
    }
  }
  if (queriedFields.size) {
    const profiles = [...new Set(ctx.grants.map((grant) => grant.profileId))];
    const masks = (await db
      .prepare(
        `SELECT f.key FROM field_masks m JOIN ticket_fields f ON f.id = m.field_id
       WHERE m.profile_id IN (SELECT value FROM ${jsonEach(db)}(?))`,
      )
      .all(JSON.stringify(profiles))) as { key: string }[];
    // Section names are stored per ticket. Any mask in the viewer's grants
    // needs per-ticket evaluation, but viewers with no masks can page in SQL.
    if (masks.length && queriedFields.has(DESCRIPTION_SECTIONS)) return null;
    if (masks.some(({ key }) => queriedFields.has(key))) return null;
  }
  // When there are no individual exceptions, omit the otherwise unique
  // subject list from a batched or cached page. Restrictions remain in SQL
  // and the caller evaluates each viewer's rights on the selected IDs.
  const spaces = (await db
    .prepare(
      coalesce
        ? "SELECT id, CASE WHEN EXISTS (SELECT 1 FROM ticket_visibility_allow) THEN 1 ELSE 0 END AS exceptions FROM spaces"
        : "SELECT id FROM spaces",
    )
    .all()) as { id: string; exceptions?: number }[];
  const permitted = (right: "view" | "visibility") =>
    spaces
      .filter(({ id }) => !ctx.deletedSpaces?.has(id))
      .filter(({ id }) =>
        ctx.grants.some((grant) => wholeSpace(grant, id, ctx.policies.get(id)) && grant.rights[right]?.includes("all")),
      )
      .map(({ id }) => id);
  const viewSpaces = permitted("view");
  const visibilitySpaces = permitted("visibility");
  return {
    sql: `t.space_id IN (SELECT value FROM ${jsonEach(db)}(?)) AND NOT EXISTS (
      SELECT 1 FROM ticket_restrictions sr JOIN tickets src ON src.id = sr.source_id
      WHERE (sr.ticket_id = t.id OR sr.ticket_id IN
        (SELECT rw.feature_id FROM ticket_rework rw WHERE rw.ticket_id = t.id))
      AND src.space_id NOT IN (SELECT value FROM ${jsonEach(db)}(?))
      AND NOT EXISTS (SELECT 1 FROM ticket_visibility_allow va WHERE va.ticket_id = src.id
        AND va.subject_kind || ':' || va.subject_id IN (SELECT value FROM ${jsonEach(db)}(?)))
      ${fullOnly ? "" : "AND NOT (src.visibility = 'title_only' AND src.id = t.id)"}
    )`,
    params: [
      JSON.stringify(viewSpaces),
      JSON.stringify(visibilitySpaces),
      JSON.stringify(spaces[0]?.exceptions === 0 ? [] : [...ctx.allowKeys]),
    ],
  };
}
