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
  const rows = (await db
    .prepare(
      `SELECT t.key AS feature,b.id,b.created_at AS at,${jsonExtract(db)}(b.field_values, '$.severity') AS severity
 FROM tickets t JOIN ${jsonEach(db)}(?) j ON j.value=t.id
 JOIN ticket_types kind ON kind.id=t.type_id AND kind.key='story'
 LEFT JOIN ticket_rework r ON r.feature_id=t.id
 LEFT JOIN tickets b ON b.id=r.ticket_id AND b.created_at<=? AND b.deleted_at IS NULL AND b.is_test=0 AND b.archived_at IS NULL AND b.cancel_reason IS NULL AND COALESCE(b.outcome,'')<>'cancelled'
 WHERE t.archived_at IS NULL AND t.is_test=0 AND t.cancel_reason IS NULL AND COALESCE(t.outcome,'')<>'cancelled'`,
    )
    .all(JSON.stringify(readable), cutoff)) as {
    feature: string;
    id: string | null;
    at: number;
    severity: string | null;
  }[];
  const bugIds = rows.flatMap((row) => (row.id ? [row.id] : []));
  const allowed = new Map<string, Set<string>>();
  for (let i = 0; i < bugIds.length; i += 100) {
    for (const [id, a] of await tickets.access.evaluateMany(viewer, bugIds.slice(i, i + 100), ctx))
      if (a.level === "full") allowed.set(id, a.profiles);
  }
  const masks = await tickets.access.maskedFieldsFor(allowed);
  for (const { feature, id, at, severity } of rows) {
    const entry = result.get(feature) ?? { bugs: [], complete: true };
    const list = entry.bugs;
    result.set(feature, entry);
    if (!id) continue;
    if (!allowed.has(id)) {
      entry.complete = false;
      continue;
    }
    const critical = masks.get(id)?.has("severity")
      ? null
      : severity === "field-severity-critical" || severity === "field-severity-blocker"
        ? true
        : severity === "field-severity-normal" || severity === "field-severity-minor"
          ? false
          : null;
    list.push({ at, critical });
  }
  return result;
}
