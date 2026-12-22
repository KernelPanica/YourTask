import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";
import type { Connection, Prepared, Transaction } from "./connection.js";
export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

interface Scope {
  active: boolean;
  suspended: boolean;
  pending: Promise<void>;
}

/** One queue per handle prevents unrelated requests using the same SQLite transaction across awaits. */
export class SqliteDatabase implements Connection {
  readonly dialect = "sqlite";
  private readonly scope = new AsyncLocalStorage<Scope>();
  private tail: Promise<void> = Promise.resolve();
  private counter = 0;
  private readonly handle: BetterSqlite3.Database;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.handle = new BetterSqlite3(path);
    this.handle.pragma("journal_mode = WAL");
    this.handle.pragma("foreign_keys = ON");
    this.handle.pragma("busy_timeout = 5000");
  }
  get inTransaction() {
    return !!this.scope.getStore()?.active;
  }
  get name() {
    return this.handle.name;
  }
  get open() {
    return this.handle.open;
  }
  private queued<T>(work: () => T | Promise<T>): Promise<T> {
    const current = this.scope.getStore();
    if (current)
      return Promise.resolve().then(() => {
        if (!current.active || current.suspended) throw new Error("SQLite transaction scope is no longer available");
        return work();
      });
    const job = this.tail.then(work);
    this.tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  prepare(sql: string): Prepared {
    let native: BetterSqlite3.Statement | undefined;
    let raw = false,
      pluck = false;
    const statement = () => {
      if (!native) {
        native = this.handle.prepare(sql);
        if (raw) native.raw();
        if (pluck) native.pluck();
      }
      return native;
    };
    const result: Prepared = {
      get: (...values) => this.queued(() => statement().get(...values)),
      all: (...values) => this.queued(() => statement().all(...values)),
      run: (...values) => this.queued(() => statement().run(...values)),
      raw: (value = true) => {
        raw = value;
        native?.raw(value);
        return result;
      },
      pluck: (value = true) => {
        pluck = value;
        native?.pluck(value);
        return result;
      },
    };
    return result;
  }
  transaction<T, A extends unknown[]>(callback: (...args: A) => T | Promise<T>): Transaction<T, A> {
    const run =
      (mode: "IMMEDIATE" | "DEFERRED" | "EXCLUSIVE") =>
      (...args: A) => {
        const parent = this.scope.getStore();
        const execute = async () => {
          const name = "task_" + ++this.counter;
          const child: Scope = { active: true, suspended: false, pending: Promise.resolve() };
          this.handle.exec(parent ? "SAVEPOINT " + name : "BEGIN " + mode);
          try {
            const result = await this.scope.run(child, () => callback(...args));
            await child.pending;
            child.active = false;
            this.handle.exec(parent ? "RELEASE SAVEPOINT " + name : "COMMIT");
            return result;
          } catch (error) {
            await child.pending;
            child.active = false;
            if (this.handle.inTransaction) {
              this.handle.exec(parent ? "ROLLBACK TO SAVEPOINT " + name : "ROLLBACK");
              if (parent) this.handle.exec("RELEASE SAVEPOINT " + name);
            }
            throw error;
          } finally {
            child.active = false;
          }
        };
        if (!parent) return this.queued(execute);
        if (!parent.active) return Promise.reject(new Error("SQLite transaction scope is no longer available"));
        const job = parent.pending.then(async () => {
          parent.suspended = true;
          try {
            return await execute();
          } finally {
            parent.suspended = false;
          }
        });
        parent.pending = job.then(
          () => {},
          () => {},
        );
        return job;
      };
    const immediate = run("IMMEDIATE");
    return Object.assign(immediate, { immediate, deferred: run("DEFERRED"), exclusive: run("EXCLUSIVE") });
  }
  exec(sql: string) {
    return this.queued(() => {
      this.handle.exec(sql);
    });
  }
  pragma(sql: string, options?: BetterSqlite3.PragmaOptions) {
    return this.queued(() => this.handle.pragma(sql, options));
  }
  function(name: string, options: BetterSqlite3.RegistrationOptions, fn: (...args: unknown[]) => unknown) {
    this.handle.function(name, options, fn);
  }
  backup(destination: string, options?: BetterSqlite3.BackupOptions) {
    return this.queued(() => this.handle.backup(destination, options));
  }
  close() {
    return this.queued(() => {
      if (this.handle.open) this.handle.close();
    });
  }
  migrate(folder = migrationsFolder) {
    return this.queued(() => {
      this.handle.pragma("foreign_keys = OFF");
      try {
        drizzleMigrate(drizzle(this.handle), { migrationsFolder: folder });
        const violations = this.handle.pragma("foreign_key_check") as unknown[];
        if (violations.length) throw new Error(`Migration left ${violations.length} broken foreign key reference(s)`);
      } finally {
        this.handle.pragma("foreign_keys = ON");
      }
    });
  }
}
export function openDatabase(path: string) {
  return new SqliteDatabase(path);
}
export function migrate(db: SqliteDatabase) {
  return db.migrate();
}
