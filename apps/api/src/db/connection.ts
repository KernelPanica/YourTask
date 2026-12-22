export interface Prepared {
  get(...args: unknown[]): Promise<unknown>;
  all(...args: unknown[]): Promise<unknown[]>;
  run(...args: unknown[]): Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  raw(value?: boolean): Prepared;
  pluck(value?: boolean): Prepared;
}

export type Transaction<T, A extends unknown[]> = ((...args: A) => Promise<T>) & {
  immediate: (...args: A) => Promise<T>;
  deferred: (...args: A) => Promise<T>;
  exclusive: (...args: A) => Promise<T>;
};

export interface Connection {
  readonly dialect: "sqlite" | "postgres";
  readonly inTransaction: boolean;
  prepare(sql: string): Prepared;
  exec(sql: string): Promise<void>;
  transaction<T, A extends unknown[]>(callback: (...args: A) => Promise<T> | T): Transaction<T, A>;
  close(): Promise<void>;
}
