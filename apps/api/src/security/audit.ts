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
  await db
    .prepare("INSERT INTO security_events (id, at, actor_id, actor_name, action, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .run(randomUUID(), Date.now(), actor.id, actor.name, action, JSON.stringify(detail));
}
