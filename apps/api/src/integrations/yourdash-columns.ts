import type { Ticket, TicketSummary } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { visibleSql } from "../directory/common.js";
import { placeholders } from "../ticket-types/common.js";
import type { TicketRow, TicketService } from "../tickets/service.js";

type Projection = Pick<Ticket, "key" | "typeId"> & Pick<TicketSummary, "values" | "masked">;
type FieldRow = {
  type_id: string;
  key: string;
  name: string;
  kind: string;
  scale_id: string | null;
  dimension_id: string | null;
};

/** A single page of visible rows, never the entire selection. The same projection
 * supplies labels on a read-only card without fetching edit options or a user directory. */
export async function roadmapColumns(db: Database, tickets: TicketService, viewer: UserRow, keys: string[]) {
  const rows = (await db
    .prepare(
      `SELECT t.* FROM tickets t
    WHERE t.key IN (${placeholders(keys)}) AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
    AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id=t.id)`,
    )
    .all(...keys)) as TicketRow[];
  const access = await tickets.access.evaluateMany(
    viewer,
    rows.map((row) => row.id),
    await tickets.access.context(viewer),
  );
  const readable = rows.filter((row) => access.get(row.id)?.level === "full");
  // Use the ordinary masked projection including the extra absence-reason policy.
  const projected = await tickets.summaries(viewer, readable, access);
  return { items: await roadmapFields(db, tickets, viewer, projected) };
}

export async function roadmapFields(db: Database, tickets: TicketService, viewer: UserRow, rows: Projection[]) {
  const types = [...new Set(rows.map((row) => row.typeId))];
  if (!types.length) return [];
  const fields = (await db
    .prepare(
      `SELECT tf.type_id,f.key,f.name,f.kind,f.scale_id,f.dimension_id
    FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id
    WHERE tf.type_id IN (${placeholders(types)}) AND tf.document_purpose=0 AND ${visibleSql(viewer, "f.is_test")}
    ORDER BY tf.position,f.id`,
    )
    .all(...types)) as FieldRow[];
  const labels = new Map<string, string>();
  const items = [];
  for (const row of rows) {
    const cells = [];
    const hidden = new Set(row.masked);
    for (const field of fields) {
      if (
        row.typeId !== field.type_id ||
        hidden.has("values") ||
        hidden.has(field.key) ||
        hidden.has("values." + field.key)
      )
        continue;
      const raw = row.values?.[field.key];
      const id = JSON.stringify([field.key, raw]);
      if (!labels.has(id)) labels.set(id, await tickets.history.fieldText(field, raw));
      cells.push({ key: field.key, name: field.name, kind: field.kind, text: labels.get(id) ?? "" });
    }
    items.push({ key: row.key, fields: cells });
  }
  return items;
}
