import type { Database } from "../db/index.js";
type Handler = (ticketId: string, event: string, eventId: string) => Promise<void>;
const handlers = new WeakMap<Database, Handler>();
/** Application wiring owns the scheduled engine; event rules depend only on this narrow dispatch port. */
export function registerScheduledEvents(db: Database, handler: Handler) {
  handlers.set(db, handler);
  return () => {
    if (handlers.get(db) === handler) handlers.delete(db);
  };
}
export async function dispatchScheduledEvent(db: Database, ticketId: string, event: string, eventId: string) {
  await handlers.get(db)?.(ticketId, event, eventId);
}
