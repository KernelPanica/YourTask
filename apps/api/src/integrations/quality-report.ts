import type { Database } from "../db/index.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import type { TicketService } from "../tickets/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { ViewerContext, TicketAccess } from "../access/service.js";

export async function visibleTestBugs(
  db: Database,
  tickets: TicketService,
  viewer: UserRow,
  ctx: ViewerContext,
  accs: Map<string, TicketAccess>,
  ids: string[],
  cutoff = Number.MAX_SAFE_INTEGER,
) {
  const readable = [...new Set(ids.filter((id) => accs.get(id)?.level === "full"))];
  const result = new Map<string, { bugs: { at: number; critical: boolean | null }[]; complete: boolean }>();
  if (!readable.length) return result;
  // A test bug has one canonical feature. Generic links don't prove a QA finding.
  // Resolve the current field and option in one batch. Retired or detached
  // options have unknown severity and must not silently become non-critical.
  const value = jsonExtract(db);
  const severity = `${value}(bug_rules.config_json, '$.severity')`;
  const rows = (await db
    .prepare(
      `SELECT t.key AS feature,b.id,b.created_at AS at,f.key AS field_key,
        CASE WHEN o.id IS NULL THEN NULL
          WHEN EXISTS (SELECT 1 FROM ${jsonEach(db)}(${severity}, '$.blockingOptionIds') flags WHERE flags.value=o.id)
          THEN 1 ELSE 0 END AS critical
 FROM tickets t JOIN ${jsonEach(db)}(?) j ON j.value=t.id
 JOIN workflow_type_bindings kind ON kind.type_id=t.type_id AND CAST(${value}(kind.config_json,'$.feature') AS TEXT) IN ('1','true')
 LEFT JOIN ticket_rework r ON r.feature_id=t.id
 LEFT JOIN tickets b ON b.id=r.ticket_id AND b.created_at<=? AND b.deleted_at IS NULL AND b.is_test=0 AND b.archived_at IS NULL AND b.cancel_reason IS NULL AND COALESCE(b.outcome,'')<>'cancelled'
 LEFT JOIN workflow_type_bindings bug_rules ON bug_rules.type_id=b.type_id
 LEFT JOIN ticket_type_fields tf ON tf.type_id=b.type_id AND tf.field_id=${value}(${severity}, '$.fieldId')
 LEFT JOIN ticket_fields f ON f.id=tf.field_id AND f.kind='list'
 LEFT JOIN ticket_field_options o ON o.field_id=f.id AND o.id=${value}(b.field_values,'$.' || f.key)
 WHERE t.archived_at IS NULL AND t.is_test=0 AND t.cancel_reason IS NULL AND COALESCE(t.outcome,'')<>'cancelled'`,
    )
    .all(JSON.stringify(readable), cutoff)) as {
    feature: string;
    id: string | null;
    at: number;
    field_key: string | null;
    critical: number | null;
  }[];
  const bugIds = rows.flatMap((row) => (row.id ? [row.id] : []));
  const allowed = new Map<string, Set<string>>();
  for (let i = 0; i < bugIds.length; i += 100) {
    for (const [id, a] of await tickets.access.evaluateMany(viewer, bugIds.slice(i, i + 100), ctx))
      if (a.level === "full") allowed.set(id, a.profiles);
  }
  const masks = await tickets.access.maskedFieldsFor(allowed);
  for (const { feature, id, at, field_key: fieldKey, critical } of rows) {
    const entry = result.get(feature) ?? { bugs: [], complete: true };
    const list = entry.bugs;
    result.set(feature, entry);
    if (!id) continue;
    if (!allowed.has(id)) {
      entry.complete = false;
      continue;
    }
    const mask = masks.get(id);
    const hidden = !fieldKey || mask?.has(fieldKey) || mask?.has("values") || mask?.has(`values.${fieldKey}`);
    list.push({ at, critical: hidden || critical === null ? null : Boolean(critical) });
  }
  return result;
}
