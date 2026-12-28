/// <reference lib="es2024.promise" />
import { scheduler } from "node:timers/promises";
import type { Connection } from "../db/connection.js";
import { largeRead } from "../db/request-scheduling.js";

export interface SearchPage {
  total: number;
  ids: string[];
  hiddenDone: number;
}

// A batch owns one large-read slot. Even if "me()" or different grants turn
// the same text into different SQL, it must only run one scan at a time.
export class SearchBatch {
  readonly asOf = Date.now();
  private tail = Promise.resolve();
  private readonly pages = new Map<string, Promise<SearchPage>>();

  scan<T>(read: () => Promise<T>): Promise<T> {
    const result = this.tail.then(read);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  page(key: string, read: () => Promise<SearchPage>): Promise<SearchPage> {
    const running = this.pages.get(key);
    if (running) return running;
    const pending = this.scan(read).finally(() => this.pages.delete(key));
    this.pages.set(key, pending);
    return pending;
  }
}

type Pool = Pick<Connection, "dialect" | "inTransaction">;
interface Pending {
  gate: PromiseWithResolvers<SearchBatch | undefined>;
  jobs: Promise<unknown>[];
}

// Only requests waiting *before* admission can meet. Their rights, masks,
// response bodies and preferences always remain local to each caller.
export function searchQueue(db: Pool, batchLimit = 8) {
  const waiting = new Map<string, Pending>();
  return function schedule<T>(key: string, work: (batch?: SearchBatch) => Promise<T>): Promise<T> {
    if (db.dialect !== "postgres" || db.inTransaction) return largeRead(db, () => work());
    const group: Pending = waiting.get(key) ?? { gate: Promise.withResolvers(), jobs: [] };
    // Attach work in the caller's async context, including its request ID.
    const result = group.gate.promise.then(work);
    group.jobs.push(result);
    if (group.jobs.length === 1) {
      waiting.set(key, group);
      const close = () => {
        if (waiting.get(key) === group) waiting.delete(key);
      };
      void largeRead(db, async () => {
        // Let already-ready callers join before admission, even when no writer
        // holds the slot. The cohort stays bounded and closes before any work
        // compiles its SQL/ACL; arrivals after this turn get a fresh cohort.
        await scheduler.yield();
        close();
        group.gate.resolve(group.jobs.length > 1 ? new SearchBatch() : undefined);
        await Promise.allSettled(group.jobs);
      }).catch((error: unknown) => {
        close();
        group.gate.reject(error);
      });
    }
    if (group.jobs.length >= batchLimit) waiting.delete(key);
    return result;
  };
}
