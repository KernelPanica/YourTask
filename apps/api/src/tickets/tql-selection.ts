import type { Database } from "../db/index.js";
import type { TicketAccess } from "../access/service.js";

export type VisibleBatch = (ids: string[], access: Map<string, TicketAccess>) => Promise<void>;

/** Exact ACL pagination without retaining all candidates or their access decisions. */
export async function selectAccessiblePage(options: {
  db: Database;
  from: string;
  params: unknown[];
  orderSql: string;
  oldDone: string | null;
  doneBefore: number | undefined;
  page: { offset: number; limit: number } | undefined;
  visit?: VisibleBatch | undefined;
  evaluate: (ids: string[]) => Promise<Map<string, TicketAccess>>;
  accepts: (id: string, typeId: string, access: TicketAccess) => Promise<boolean>;
}) {
  const { db, from, params, orderSql, oldDone, doneBefore, page, visit } = options;
  if (visit && (page || !db.inTransaction)) throw new Error("A full scan requires its own snapshot");
  const ids: string[] = [];
  const accs = new Map<string, TicketAccess>();
  let total = 0;
  let hiddenDone = 0;
  const batchSize = 500;
  let after: string | undefined;
  for (let offset = 0; ; offset += batchSize) {
    // Full reports have no display order. Seek by the stable primary key so we
    // never sort and skip a growing prefix of an already checked selection.
    const tail = visit
      ? `${after === undefined ? "" : "AND t.id > ?"} ORDER BY t.id LIMIT ?`
      : `ORDER BY ${orderSql} LIMIT ? OFFSET ?`;
    const bounds = visit ? (after === undefined ? [batchSize] : [after, batchSize]) : [batchSize, offset];
    const rows = (await db
      .prepare(
        `SELECT t.id, t.type_id${oldDone ? `, CASE WHEN (${oldDone}) THEN 1 ELSE 0 END AS old_done` : ""}
       ${from} ${tail}`,
      )
      .all(...(oldDone ? [doneBefore] : []), ...params, ...bounds)) as {
      id: string;
      type_id: string;
      old_done?: number;
    }[];
    if (!rows.length) break;
    const batchAccess = await options.evaluate(rows.map(({ id }) => id));
    for (const { id, type_id, old_done } of rows) {
      const acc = batchAccess.get(id);
      if (!acc || !(await options.accepts(id, type_id, acc))) continue;
      if (old_done) {
        hiddenDone++;
        continue;
      }
      const index = total++;
      if (!page || (index >= page.offset && index < page.offset + page.limit)) {
        ids.push(id);
        accs.set(id, acc);
      }
    }
    if (visit) {
      await visit(ids, accs);
      ids.length = 0;
      accs.clear();
      after = rows[rows.length - 1]!.id;
    }
    if (rows.length < batchSize) break;
  }
  return { ids, accs, total, hiddenDone };
}
