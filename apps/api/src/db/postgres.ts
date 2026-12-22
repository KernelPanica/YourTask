import type { Connection, Prepared, Transaction } from "./connection.js";
import { PostgresTransport, type PostgresResult } from "@yourworkspace/postgres/async-transport";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
export type { PostgresResult } from "@yourworkspace/postgres/async-transport";

// Native asynchronous PostgreSQL adapter. Only positional markers are converted;
// repositories select PostgreSQL SQL explicitly. Failed statements are never retried.

function placeholders(sql: string) {
  // PostgreSQL JSON existence uses ?|. Keep it intact, while ?|| is a binding followed by concatenation.
  let n = 0;
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\?\|(?!\|)|\?/g, (token) => (token === "?" ? "$" + ++n : token));
}
export interface PostgresOptions {
  driverModule?: string;
}
export class PostgresDatabase implements Connection {
  readonly dialect = "postgres";
  private readonly transport: PostgresTransport;
  constructor(url: string, options: PostgresOptions = {}) {
    this.transport = new PostgresTransport({
      url,
      module: options.driverModule ?? pathToFileURL(createRequire(import.meta.url).resolve("pg")).href,
      numericOids: [20],
    });
  }
  query(text: string, values: unknown[] = [], options: { timeoutMs?: number } = {}): Promise<PostgresResult> {
    return this.transport.query(text, values, options.timeoutMs);
  }
  async exec(sql: string) {
    await this.query(sql);
  }
  prepare(sql: string): Prepared {
    const query = placeholders(sql),
      execute = this.query.bind(this);
    let raw = false,
      pluck = false;
    const run = (args: unknown[]) => {
      if (/\b(?:json_each|json_extract|rowid|sqlite_master|MATCH|INSERT OR|PRAGMA|total_changes)\b/i.test(sql))
        throw new Error("SQLite-only query requires explicit PostgreSQL migration");
      return execute(query, args.length === 1 && Array.isArray(args[0]) ? args[0] : args);
    };
    const rows = async (args: unknown[]) => {
      const result = await run(args);
      return result.rows.map((row) =>
        pluck ? row[0] : raw ? row : Object.fromEntries(result.fields.map((field, i) => [field, row[i]])),
      );
    };
    const statement: Prepared = {
      async run(...args: unknown[]) {
        return { changes: (await run(args)).changes, lastInsertRowid: 0 };
      },
      all(...args: unknown[]) {
        return rows(args);
      },
      async get(...args: unknown[]) {
        return (await rows(args))[0];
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
  transaction<T, A extends unknown[]>(
    callback: (...args: A) => T | Promise<T>,
    options: { timeoutMs?: number } = {},
  ): Transaction<T, A> {
    const run = (...args: A) => this.transport.transaction(() => callback(...args), options);
    return Object.assign(run, { immediate: run, deferred: run, exclusive: run });
  }
  get inTransaction() {
    return this.transport.inTransaction;
  }
  close() {
    return this.transport.close();
  }
}
