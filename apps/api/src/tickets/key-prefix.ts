import type { Database } from "../db/index.js";

export const DEFAULT_TICKET_PREFIX = "TASK";
export const TICKET_PREFIX = /^[A-Z][A-Z0-9]{0,9}$/;

/** When the installer did not set a prefix, continue the installation's existing series.
 * The global number only increases. Archived cards still belong to that series. */
export async function resolveTicketPrefix(db: Database, configured?: string): Promise<string> {
  if (configured) {
    if (!TICKET_PREFIX.test(configured)) throw new Error("Invalid ticket key prefix");
    return configured;
  }
  const last = (await db.prepare("SELECT key FROM tickets WHERE is_test=0 ORDER BY number DESC LIMIT 1").get()) as
    | { key: string }
    | undefined;
  const previous = last?.key.replace(/-\d+$/, "");
  return previous && TICKET_PREFIX.test(previous) ? previous : DEFAULT_TICKET_PREFIX;
}
