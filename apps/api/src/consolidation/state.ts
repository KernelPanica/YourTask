import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { jsonEach } from "../db/product-sql.js";
import type { TicketService } from "../tickets/service.js";
import type { UserRow } from "../auth/sessions.js";
import { AppError } from "../errors.js";
export type Row = Record<string, string | number | null>;
const specs = {
  tickets: ["id"],
  ticket_people: ["ticket_id", "user_id", "role"],
  ticket_comments: ["id"],
  attachments: ["id"],
  attachment_uploads: ["id"],
  ticket_web_links: ["id"],
  ticket_links: ["id"],
  ticket_parents: ["parent_id", "child_id"],
  ticket_redirects: ["source_id"],
  ticket_visibility_allow: ["ticket_id", "subject_kind", "subject_id"],
  ticket_restrictions: ["ticket_id", "source_id"],
  ticket_closure: ["ancestor_id", "descendant_id"],
  import_ticket_aliases: ["ticket_id", "alias"],
  ticket_source_links: ["ticket_id", "provider", "url"],
} as const;
export type State = Record<keyof typeof specs, Row[]>;
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (table: keyof typeof specs, row: Row) => JSON.stringify(specs[table].map((field) => row[field]));
export async function graph(db: Database, ids: string[]) {
  const result = new Set(ids);
  let frontier = ids;
  while (frontier.length) {
    const rows = (await db
      .prepare(
        `SELECT parent_id AS a,child_id AS b FROM ticket_parents WHERE parent_id IN(SELECT value FROM ${jsonEach(db)}(?)) OR child_id IN(SELECT value FROM ${jsonEach(db)}(?))`,
      )
      .all(JSON.stringify(frontier), JSON.stringify(frontier))) as { a: string; b: string }[];
    frontier = [];
    for (const row of rows)
      for (const id of [row.a, row.b])
        if (!result.has(id)) {
          result.add(id);
          frontier.push(id);
        }
    if (result.size > 500)
      throw new AppError(
        422,
        "validation_failed",
        "Affected hierarchy exceeds 500 objects; split the reviewed package",
      );
  }
  return [...result].sort();
}
export async function capture(db: Database, ids: string[]): Promise<State> {
  const state = {} as State;
  const j = JSON.stringify(ids),
    set = `SELECT value FROM ${jsonEach(db)}(?)`;
  for (const table of Object.keys(specs) as (keyof State)[]) {
    const column = table === "tickets" ? "id" : "ticket_id";
    const pair =
      table === "ticket_links"
        ? ["from_id", "to_id"]
        : table === "ticket_parents"
          ? ["parent_id", "child_id"]
          : table === "ticket_redirects"
            ? ["source_id", "target_id"]
            : table === "ticket_closure"
              ? ["ancestor_id", "descendant_id"]
              : null;
    const where = pair ? `${pair[0]} IN(${set}) OR ${pair[1]} IN(${set})` : `${column} IN(${set})`;
    const rows = (await db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...(pair ? [j, j] : [j]))) as Row[];
    state[table] = rows.sort((a, b) => key(table, a).localeCompare(key(table, b)));
  }
  return state;
}
export async function audience(db: Database, tickets: TicketService, ids: string[]) {
  const accounts = await orm(db).select().from(users).all();
  if (accounts.length > 500)
    throw new AppError(
      422,
      "validation_failed",
      "Audience exceeds the online proof limit; offline ACL review required",
    );
  const matrix: Record<string, Record<string, string>> = {};
  for (const user of accounts) {
    const ctx = await tickets.access.context(user);
    const access = await tickets.access.evaluateMany(user, ids, ctx);
    const profiles = new Map<string, Set<string>>();
    for (const acc of access.values()) profiles.set([...acc.profiles].sort().join(","), acc.profiles);
    const masks = await tickets.access.maskedFieldsFor(profiles);
    const entries: Record<string, string> = {};
    for (const id of ids) {
      const acc = access.get(id)!;
      entries[id] = JSON.stringify({
        level: acc.level,
        rights: [...acc.rights].sort(),
        masked: [...(masks.get([...acc.profiles].sort().join(",")) ?? [])].sort(),
      });
    }
    matrix[user.id] = entries;
  }
  return matrix;
}
const securityTables = [
  "access_grants",
  "access_profiles",
  "field_masks",
  "feature_team_members",
  "guild_members",
  "feature_teams",
  "guilds",
  "spaces",
  "automation_rules",
  "automation_schedules",
  "status_schemes",
  "scheme_statuses",
  "ticket_fields",
  "ticket_types",
  "ticket_type_fields",
  "ticket_templates",
  "attachment_settings",
  "link_types",
  "dimension_options",
  "wip_settings",
] as const;
export async function currentActor(db: Database, viewer: UserRow) {
  const actual = await orm(db).select().from(users).where(eq(users.id, viewer.id)).get();
  if (!actual || actual.deactivatedAt) throw new AppError(403, "forbidden", "Actor is no longer active");
  return actual;
}
export async function securityDigest(db: Database) {
  const accounts = await db.prepare("SELECT id,role,deactivated_at,is_test FROM users ORDER BY id").all();
  const state: Record<string, unknown> = { accounts };
  for (const table of securityTables) {
    const rows = await db.prepare(`SELECT * FROM ${table}`).all();
    state[table] = rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return digest(state);
}
export async function lockPackageTables(db: Database) {
  if (db.dialect === "postgres")
    await db.exec(
      `LOCK TABLE ${[...new Set([...Object.keys(specs), ...securityTables, "users"])].join(",")} IN SHARE ROW EXCLUSIVE MODE`,
    );
}
export async function restore(db: Database, before: State, after: State, viewer: UserRow) {
  // Only rows known to this package may be removed; append-only history is deliberately absent.
  for (const table of (Object.keys(specs) as (keyof State)[]).filter((table) => table !== "tickets").reverse()) {
    const old = new Set(before[table].map((row) => key(table, row)));
    for (const row of after[table])
      if (!old.has(key(table, row))) {
        if (["ticket_comments", "attachments", "attachment_uploads", "ticket_web_links"].includes(table))
          throw new AppError(409, "conflict", "Unattributed content prevents automatic recovery; nothing was removed");
        if (
          table === "ticket_source_links" &&
          !before[table].some((original) => original.provider === row.provider && original.url === row.url)
        )
          throw new AppError(409, "conflict", "Unattributed source reference prevents automatic recovery");
        if (table === "ticket_links" && !["link-duplicates", "link-clones"].includes(String(row.type_id)))
          throw new AppError(409, "conflict", "Unattributed incoming relation prevents automatic recovery");
        const fields = specs[table];
        await db
          .prepare(
            `DELETE FROM ${table} WHERE ${fields.map((field) => `${field} IS NOT DISTINCT FROM ?`).join(" AND ")}`,
          )
          .run(...fields.map((field) => row[field]));
      }
  }
  for (const table of Object.keys(specs) as (keyof State)[]) {
    for (const original of before[table]) {
      const row = { ...original };
      if (table === "tickets") {
        const current = (await db.prepare("SELECT version FROM tickets WHERE id=?").get(row.id)) as { version: number };
        row.version = current.version + 1;
        row.updated_at = Date.now();
        row.updated_by = viewer.id;
      }
      const fields = Object.keys(row);
      if (fields.some((field) => !/^[a-z_][a-z0-9_]*$/.test(field))) throw new Error("Unsupported snapshot column");
      const primary = specs[table] as readonly string[],
        changed = fields.filter((field) => !primary.includes(field));
      await db
        .prepare(
          `INSERT INTO ${table}(${fields.join(",")}) VALUES(${fields.map(() => "?").join(",")}) ON CONFLICT(${primary.join(",")}) DO ${changed.length ? `UPDATE SET ${changed.map((field) => `${field}=excluded.${field}`).join(",")}` : "NOTHING"}`,
        )
        .run(...fields.map((field) => row[field]));
    }
  }
}
