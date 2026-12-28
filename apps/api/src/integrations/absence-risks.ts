import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import type { TicketService } from "../tickets/service.js";

type Edge = { source: string; target: string };
export function propagateRisks(overlaps: Edge[], links: Edge[], visible: Set<string>) {
  const next = new Map<string, string[]>(),
    risks = new Set<string>();
  for (const { source, target } of links) {
    if (!visible.has(source) || !visible.has(target)) continue;
    const children = next.get(source) ?? [];
    children.push(target);
    next.set(source, children);
  }
  for (const { source, target } of overlaps) if (visible.has(source) && visible.has(target)) risks.add(target);
  // Set iteration visits new entries once, even with multiple paths or a legacy cycle.
  for (const id of risks) for (const child of next.get(id) ?? []) risks.add(child);
  return risks;
}

// Only follow active predecessors of this page. Never return the reason, person or source ticket.
export async function absenceRisks(db: Database, tickets: TicketService, viewer: UserRow, ids: string[]) {
  const each = jsonEach(db);
  const links = (await db
    .prepare(
      `WITH RECURSIVE upstream(id) AS (
   SELECT t.id FROM tickets t JOIN ${each}(?) j ON j.value=t.id
   UNION
   SELECT l.from_id FROM upstream u JOIN ticket_links l ON l.to_id=u.id
   JOIN link_types k ON k.id=l.type_id AND k.key='blocks'
 )
 SELECT l.from_id AS source,l.to_id AS target FROM upstream u JOIN ticket_links l ON l.to_id=u.id
 JOIN link_types k ON k.id=l.type_id AND k.key='blocks'
 JOIN tickets a ON a.id=l.from_id JOIN tickets b ON b.id=l.to_id
 JOIN scheme_statuses sa ON sa.id=a.status_id JOIN scheme_statuses sb ON sb.id=b.status_id
 WHERE a.deleted_at IS NULL AND b.deleted_at IS NULL AND a.archived_at IS NULL AND b.archived_at IS NULL
 AND a.is_test=0 AND b.is_test=0 AND a.type_id<>? AND b.type_id<>? AND sa.category<>'done' AND sb.category<>'done'`,
    )
    .all(JSON.stringify(ids), ABSENCE_TYPE_ID, ABSENCE_TYPE_ID)) as Edge[];
  const candidates = new Set([...ids, ...links.map((l) => l.source)]);
  const overlaps = (await db
    .prepare(
      `SELECT DISTINCT a.id AS source,t.id AS target
 FROM tickets t JOIN ${each}(?) j ON j.value=t.id JOIN scheme_statuses s ON s.id=t.status_id
 JOIN ticket_people p ON p.ticket_id=t.id AND p.role='assignee'
 JOIN ticket_people other ON other.user_id=p.user_id AND other.role='assignee'
 JOIN tickets a ON a.id=other.ticket_id AND a.type_id=?
 WHERE t.is_test=0 AND t.type_id<>? AND t.archived_at IS NULL AND t.deleted_at IS NULL AND s.category<>'done'
 AND a.is_test=0 AND a.archived_at IS NULL AND a.deleted_at IS NULL AND a.cancel_reason IS NULL
 AND COALESCE(a.outcome,'')<>'cancelled' AND a.start_date<=t.end_date AND a.end_date>=t.start_date`,
    )
    .all(JSON.stringify([...candidates]), ABSENCE_TYPE_ID, ABSENCE_TYPE_ID)) as Edge[];
  if (!overlaps.length) return new Set<string>();
  const visible = new Set(ids);
  const extra = [...new Set([...links, ...overlaps].map((e) => e.source))].filter((id) => !visible.has(id));
  const ctx = await tickets.access.context(viewer);
  for (let i = 0; i < extra.length; i += 100) {
    for (const [id, access] of await tickets.access.evaluateMany(viewer, extra.slice(i, i + 100), ctx))
      if (access.level === "full") visible.add(id);
  }
  return propagateRisks(overlaps, links, visible);
}
