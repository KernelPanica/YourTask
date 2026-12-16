// Test tooling resolves its isolated pg dependency; the implementation is production source.
import { PostgresDatabase } from "../../apps/api/src/db/postgres.ts";
export class PostgresSliceDatabase extends PostgresDatabase {
  constructor(url) {
    super(url, { driverModule: import.meta.resolve("pg") });
  }
}
