import { PostgresDatabase } from "../../apps/api/src/db/postgres.js";
export class PostgresSliceDatabase extends PostgresDatabase {
  constructor(url: string);
}
