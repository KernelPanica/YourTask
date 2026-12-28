import type { Database } from "../db/index.js";
import type { TicketAccess } from "../access/service.js";
import type { TicketService } from "../tickets/service.js";
import { forbidden } from "../access/service.js";
import { AppError } from "../errors.js";

/** Only bound text fields of this type may act as document slots. The field key
 * is stable across renames. No URL, filename or Wiki metadata is copied into it. */
export async function assertPurpose(
  db: Database,
  tickets: TicketService,
  typeId: string,
  acc: TicketAccess,
  key?: string | null,
) {
  if (key == null) return;
  tickets.requireRight(acc, "edit");
  if ((await tickets.access.maskedFields(acc.profiles)).has(key)) throw forbidden("edit");
  const field = await db
    .prepare(
      `SELECT 1 FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id
    WHERE tf.type_id=? AND f.key=? AND tf.document_purpose=1 AND f.kind='text' AND f.is_system=0`,
    )
    .get(typeId, key);
  if (!field)
    throw new AppError(400, "validation_failed", "Unknown document purpose", [
      { field: "purpose", message: "not configured for this type" },
    ]);
}

export async function documentBindings(db: Database, id: string, typeId: string) {
  const rows = (await db
    .prepare(
      `SELECT f.key, CASE WHEN EXISTS (
    SELECT 1 FROM attachments a WHERE a.ticket_id=? AND a.version_of IS NULL AND a.purpose=f.key
    UNION ALL SELECT 1 FROM ticket_web_links w WHERE w.ticket_id=? AND w.purpose=f.key
  ) THEN 1 ELSE 0 END AS bound FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id
    WHERE tf.type_id=? AND tf.document_purpose=1 AND f.kind='text' AND f.is_system=0`,
    )
    .all(id, id, typeId)) as { key: string; bound: number }[];
  return Object.fromEntries(rows.map((row) => [row.key, Boolean(row.bound)]));
}
