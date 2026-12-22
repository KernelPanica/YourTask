import { scheduler } from "node:timers/promises";
import type { Connection } from "./connection.js";

type Handle = Pick<Connection, "dialect" | "inTransaction">;

// Ticket inserts serialize on ticket_counter until commit. Ten open
// transactions waiting for the same row would otherwise occupy the whole pool.
// The database lock still enforces numbering across application processes.
const writers = new WeakMap<Handle, Promise<void>>();
export async function ticketWrite<T>(db: Handle, operation: () => Promise<T>): Promise<T> {
  if (db.inTransaction || db.dialect === "sqlite") return operation();
  const previous = writers.get(db) ?? Promise.resolve();
  const result = previous.then(operation);
  writers.set(
    db,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

// Board and search requests can each scan the whole ticket catalog. Do not let
// a burst use every connection needed by short reads and in-flight writes.
const queues = new WeakMap<Handle, { active: number; waiting: Array<() => void> }>();
const maxConcurrentScans = 2;

export async function largeRead<T>(db: Handle, operation: () => Promise<T>): Promise<T> {
  // A surrounding transaction already owns a connection. It must not wait on
  // a reader that may itself need the transaction to complete.
  if (db.inTransaction) return operation();
  let queue = queues.get(db);
  if (!queue) {
    queue = { active: 0, waiting: [] };
    queues.set(db, queue);
  }
  const slots = db.dialect === "sqlite" ? 1 : maxConcurrentScans;
  if (queue.active < slots) queue.active++;
  else await new Promise<void>((resolve) => queue.waiting.push(resolve));
  try {
    // SQLite runs synchronous steps. Leave a turn for pending requests.
    if (db.dialect === "sqlite") await scheduler.yield();
    // Await a snapshot of the queue, not subsequent arrivals.
    else await writers.get(db);
    return await operation();
  } finally {
    const next = queue.waiting.shift();
    if (next) next();
    else queue.active--;
  }
}
