import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";

/** Rework, owner searches and notifications must resolve the same active leads.
 * The first guild in stable ID order supplies the fallback owner. */
export function designLeadsSql(db: Database, source: "ticket" | "streams") {
  const streams = source === "ticket" ? "t.field_values, '$.stream'" : "?";
  return `SELECT g.lead_id FROM ${jsonEach(db)}(${streams}) stream
    JOIN guilds g ON g.id=stream.value JOIN users u ON u.id=g.lead_id
    WHERE g.is_game_design=1 AND u.deactivated_at IS NULL ORDER BY g.id`;
}

export async function designLeads(db: Database, streams: unknown) {
  if (!Array.isArray(streams) || !streams.length) return [];
  const rows = (await db.prepare(designLeadsSql(db, "streams")).all(JSON.stringify(streams))) as { lead_id: string }[];
  return rows.map((row) => row.lead_id);
}
