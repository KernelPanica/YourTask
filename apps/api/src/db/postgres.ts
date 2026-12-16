import { PostgresTransport, type PostgresResult } from "./sdk-postgres-transport.js";
export type { PostgresResult } from "./sdk-postgres-transport.js";

// Native synchronous repository bridge. Only positional markers are converted;
// repositories select PostgreSQL SQL explicitly. Failed statements are never retried.

function placeholders(sql: string) {
  let n = 0;
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\?/g, (token) => (token === "?" ? "$" + ++n : token));
}
export interface PostgresOptions {
  driverModule?: string;
}
export class PostgresDatabase {
  readonly dialect = "postgres";
  private readonly transport: PostgresTransport;
  private depth = 0;
  private pin: string | undefined;
  constructor(url: string, options: PostgresOptions = {}) {
    this.transport = new PostgresTransport({
      url,
      module: options.driverModule ?? import.meta.resolve("pg"),
      numericOids: [20],
    });
    try {
      this.query("SELECT 1");
    } catch (error) {
      void this.close();
      throw error;
    }
  }
  query(text: string, values: unknown[] = [], options: { timeoutMs?: number } = {}): PostgresResult {
    return this.transport.query(text, values, options.timeoutMs, this.depth ? this.pin : undefined, this.depth > 0);
  }
  exec(sql: string) {
    this.query(sql);
    return this;
  }
  prepare(sql: string) {
    const query = placeholders(sql),
      execute = this.query.bind(this);
    let raw = false,
      pluck = false;
    const run = (args: unknown[]) => {
      if (/\b(?:json_each|json_extract|rowid|sqlite_master|MATCH|INSERT OR|PRAGMA|total_changes)\b/i.test(sql))
        throw new Error("SQLite-only query requires explicit PostgreSQL migration");
      return execute(query, args.length === 1 && Array.isArray(args[0]) ? args[0] : args);
    };
    const rows = (args: unknown[]) => {
      const result = run(args);
      return result.rows.map((row) =>
        pluck ? row[0] : raw ? row : Object.fromEntries(result.fields.map((field, i) => [field, row[i]])),
      );
    };
    const statement = {
      run(...args: unknown[]) {
        return { changes: run(args).changes, lastInsertRowid: 0 };
      },
      all(...args: unknown[]) {
        return rows(args);
      },
      get(...args: unknown[]) {
        return rows(args)[0];
      },
      raw(value = true) {
        raw = value;
        return statement;
      },
      pluck(value = true) {
        pluck = value;
        return statement;
      },
    };
    return statement;
  }
  transaction<T, A extends unknown[]>(callback: (...args: A) => T) {
    const run = (...args: A): T => {
      const level = this.depth,
        savepoint = "yourtask_" + level;
      const begin = this.query(level ? "SAVEPOINT " + savepoint : "BEGIN");
      if (!level) this.pin = begin.connection;
      this.depth = level + 1;
      try {
        const result = callback(...args);
        if (result && typeof (result as { then?: unknown }).then === "function")
          throw new Error("Synchronous transaction cannot return a promise");
        this.query(level ? "RELEASE SAVEPOINT " + savepoint : "COMMIT");
        return result;
      } catch (error) {
        // A failed rollback must not hide an ambiguous COMMIT or the original failure.
        try {
          this.query(level ? "ROLLBACK TO SAVEPOINT " + savepoint : "ROLLBACK");
        } catch {}
        throw error;
      } finally {
        this.depth = level;
        if (!level) this.pin = undefined;
      }
    };
    run.deferred = run.immediate = run.exclusive = run;
    return run;
  }
  get inTransaction() {
    return this.depth > 0;
  }
  close() {
    return this.transport.close();
  }
}
