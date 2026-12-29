import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import type { TicketService } from "../tickets/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { TqlService } from "../tickets/tql-service.js";
import { forbidden, type TicketAccess } from "../access/service.js";
import { AppError } from "../errors.js";

/** A site decision or legacy administrator grant still requires export on every visible row. */
export function canExportReport(
  authorized: boolean,
  ids: readonly string[],
  access: ReadonlyMap<string, TicketAccess>,
) {
  return (
    authorized &&
    ids.length > 0 &&
    ids.every((id) => {
      const row = access.get(id);
      return row?.level === "full" && row.rights.has("export");
    })
  );
}

export async function exportSelection(
  db: Database,
  tickets: TicketService,
  tql: TqlService,
  viewer: UserRow,
  q: string,
  approvedByDash = false,
) {
  const query = await tql.parse(q);
  return db.transaction(async () => {
    if (db.dialect === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const ctx = await tickets.access.context(viewer);
    const { ids, total, accs } = await tql.match(viewer, query, { ctx, page: { limit: 10000, offset: 0 } });
    if (total > 10000) throw new AppError(422, "validation_failed", "Refine the selection to at most 10000 cards");
    if (!canExportReport(approvedByDash || tickets.access.isAdmin(ctx), ids, accs)) throw forbidden("export");
    const items = await db
      .prepare(
        `SELECT t.key,t.title,t.status_id AS status,t.type_id AS type FROM tickets t
   JOIN ${jsonEach(db)}(?) j ON j.value=t.id WHERE t.deleted_at IS NULL AND t.is_test=0 ORDER BY j.key`,
      )
      .all(JSON.stringify(ids));
    if (items.length !== total) throw new AppError(409, "version_conflict", "Refresh the report selection");
    await tickets.access.log(viewer, "export.yourdash", { count: items.length, format: "json" });
    return { items };
  })();
}
