import { randomUUID } from "node:crypto";
import type { Database } from "../db/index.js";

export interface SecurityActor {
  id: string | null;
  name: string;
}

/** R-3.2: append security metadata only; never include credentials or sensitive field values. */
export async function recordSecurityEvent(
  db: Database,
  actor: SecurityActor,
  action: string,
  detail: Record<string, unknown>,
) {
  await recordSecurityEvents(db, actor, action, [detail]);
}

/** One audit row per resource, one INSERT for bounded lists of up to 100. */
export async function recordSecurityEvents(
  db: Database,
  actor: SecurityActor,
  action: string,
  details: Record<string, unknown>[],
) {
  if (details.length === 0) return;
  const at = Date.now();
  await db
    .prepare(
      `INSERT INTO security_events (id, at, actor_id, actor_name, action, detail) VALUES ${details.map(() => "(?, ?, ?, ?, ?, ?)").join(",")}`,
    )
    .run(...details.flatMap((detail) => [randomUUID(), at, actor.id, actor.name, action, JSON.stringify(detail)]));
}
