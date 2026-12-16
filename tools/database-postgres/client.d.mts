import type { Database } from "../../apps/api/src/db/index.js";
export class PostgresSliceDatabase {
  constructor(url: string);
  readonly dialect: "postgres";
  exec(sql: string): this;
  prepare: Database["prepare"];
  transaction: Database["transaction"];
  readonly inTransaction: boolean;
  query(text: string, values?: unknown[]): { rows: unknown[][]; fields: string[]; changes: number };
  close(): Promise<number>;
}
