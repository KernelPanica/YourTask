import { featureOwnerSql } from "./feature-owner.js";
import { DESCRIPTION_SECTIONS } from "../access/field-masks.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { filterSeries, flatMapSeries, mapSeries } from "../db/series.js";
import { LOAD_WIP, overloadedPersonIds } from "../wip/loads.js";
import { AGED_SQL } from "./aging.js";
import { matchingTicketIds, matchingTicketBody, matchingCommentTicketIds } from "./text-search.js";

import {
  BUG_DECISIONS,
  PRIORITIES,
  STARTER_ZONES,
  TqlError,
  tqlField,
  tqlFunction,
  zoneStatuses,
  type TqlExpr,
  type TqlFieldInfo,
  type TqlOrder,
  type TqlProblem,
  type TqlValue,
} from "@yourtask/contracts";
import type { ViewerContext } from "../access/service.js";
import { type UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { visibleSql } from "../directory/common.js";
import { placeholders } from "../ticket-types/common.js";
import { ABSENCE_TYPE_ID } from "./absence.js";
import type { TicketService } from "./service.js";

type Sql = { sql: string; params: unknown[] };
const sql = (text: string, ...params: unknown[]): Sql => ({ sql: text, params });
const join = (parts: Sql[], glue: string): Sql => ({
  sql: parts.map((part) => `(${part.sql})`).join(glue),
  params: parts.flatMap((part) => part.params),
});
const NONE = sql("1 = 0");

/** Приоритет: шкала и синонимы (R-5.3 «priority = Urgent»; русские подписи). */
const PRIORITY_ALIASES: Record<string, (typeof PRIORITIES)[number]> = {
  urgent: "highest",
  critical: "highest",
  наивысший: "highest",
  срочный: "highest",
  высокий: "high",
  обычный: "normal",
  medium: "normal",
  низкий: "low",
  "самый низкий": "lowest",
};
const PRIORITY_RANK = `CASE t.priority WHEN 'lowest' THEN 1 WHEN 'low' THEN 2 WHEN 'normal' THEN 3 WHEN 'high' THEN 4 ELSE 5 END`;
const CATEGORY_ALIASES: Record<string, string> = {
  queue: "queue",
  active: "in_progress",
  in_progress: "in_progress",
  inprogress: "in_progress",
  done: "done",
  очередь: "queue",
  "в работе": "in_progress",
  завершён: "done",
};

const normalize = (text: string) => text.toLocaleLowerCase("ru").replace(/ё/g, "е");
export function priorityFromQuery(text: string) {
  const raw = normalize(text);
  return (
    PRIORITIES.find((key) => key === raw) ?? (Object.hasOwn(PRIORITY_ALIASES, raw) ? PRIORITY_ALIASES[raw] : undefined)
  );
}
const DAY = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

interface CustomField {
  id: string;
  key: string;
  kind: string;
  scale_id: string | null;
  dimension_id: string | null;
}

/** Компилятор одного запроса: зритель нужен для me(), myTeams(), myGuilds() и тестовых данных. */
export async function compileTql(db: Database, tickets: TicketService, viewer: UserRow, ctx: ViewerContext) {
  const postgres = isPostgresDatabase(db);
  const decisionRows = (await db
    .prepare(
      "SELECT w.type_id,w.config_json,f.id,f.key FROM workflow_type_bindings w JOIN ticket_type_fields tf ON tf.type_id=w.type_id JOIN ticket_fields f ON f.id=tf.field_id",
    )
    .all()) as { type_id: string; config_json: string; id: string; key: string }[];
  const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
  const decisions = decisionRows.flatMap((row) => {
    const binding = JSON.parse(row.config_json).decision as { fieldId: string; options: Record<string, string> } | null;
    if (!binding || binding.fieldId !== row.id) return [];
    return [
      `WHEN t.type_id=${literal(row.type_id)} THEN CASE ${jsonExtract(db)}(t.field_values,${literal("$.".concat(row.key))}) ${Object.entries(
        binding.options,
      )
        .map(([role, option]) => `WHEN ${literal(option)} THEN ${literal(role)}`)
        .join(" ")} END`,
    ];
  });
  const BUG_DECISION = `COALESCE((SELECT rw.decision FROM ticket_rework rw WHERE rw.ticket_id=t.id),${decisions.length ? `CASE ${decisions.join(" ")} END` : "NULL"})`;
  const REWORK_ROUNDS =
    "(SELECT rw.rework_rounds FROM ticket_rework rw WHERE rw.ticket_id = t.id AND rw.feature_id IS NOT NULL)";
  // Build this only for an owner filter. Most board queries never use it.
  let ownerLookup: ReturnType<typeof featureOwnerSql> | undefined;

  const { access } = tickets;
  const customFields = async () =>
    (await db.prepare("SELECT id, key, kind, scale_id, dimension_id FROM ticket_fields").all()) as CustomField[];

  const problem = (code: TqlProblem["code"], found: string, extra: Partial<TqlProblem> = {}) =>
    new TqlError({ code, start: 0, end: 0, found, ...extra });

  const fields = new Map((await customFields()).map((field) => [field.key.toLowerCase(), field]));
  const usedCustom = new Set<string>();

  const text = (value: TqlValue): string => {
    if (value.kind === "word" || value.kind === "string") return value.text;
    if (value.kind === "number") return String(value.value);
    return value.name;
  };

  /** Дата значения: «2026-11-20», today(), startOfWeek(), daysAgo(n). */
  function date(value: TqlValue): string {
    if (value.kind === "call") {
      const now = Date.now();
      if (value.name === "today") return isoDay(now);
      if (value.name === "daysAgo") {
        const days = value.args[0]?.kind === "number" ? value.args[0].value : Number(text(value.args[0] as TqlValue));
        return isoDay(now - days * DAY);
      }
      if (value.name === "startOfWeek") {
        const day = new Date(isoDay(now));
        const shift = (day.getUTCDay() + 6) % 7;
        return isoDay(day.getTime() - shift * DAY);
      }
      throw problem("function_not_allowed", `${value.name}()`);
    }
    const raw = text(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw problem("unknown_value", raw, { detail: "date YYYY-MM-DD" });
    return raw;
  }

  const ticketByKey = async (value: TqlValue) => {
    const key = text(value).toUpperCase();
    const row = (await db
      .prepare(`SELECT id, key FROM tickets WHERE key = ? AND ${visibleSql(viewer, "is_test")}`)
      .get(key)) as { id: string } | undefined;
    if (!row || (await access.evaluate(viewer, row.id, ctx)).level !== "full") {
      throw problem("unknown_value", key, { detail: "key" });
    }
    return row.id;
  };

  /** Значения справочного поля: системное имя латиницей или отображаемое имя (R-5.3). */
  async function ids(table: "teams" | "guilds" | "people" | "types" | "spaces", values: TqlValue[]): Promise<string[]> {
    const result = new Set<string>();
    for (const value of values) {
      if (value.kind === "call") {
        const fn = tqlFunction(value.name);
        if (value.name === "me" && table === "people") result.add(viewer.id);
        else if (value.name === "myTeams" && table === "teams")
          (
            (await db.prepare("SELECT team_id AS id FROM feature_team_members WHERE user_id = ?").all(viewer.id)) as {
              id: string;
            }[]
          ).forEach((row) => result.add(row.id));
        else if (value.name === "myGuilds" && table === "guilds")
          (
            (await db.prepare("SELECT guild_id AS id FROM guild_members WHERE user_id = ?").all(viewer.id)) as {
              id: string;
            }[]
          ).forEach((row) => result.add(row.id));
        else throw problem("function_not_allowed", `${fn?.name ?? value.name}()`);
        continue;
      }
      const raw = text(value);
      const query = {
        teams: `SELECT id FROM feature_teams WHERE (id = ? OR lower(key) = lower(?) OR lower(name) = lower(?)) AND ${visibleSql(viewer)}`,
        guilds: `SELECT id FROM guilds WHERE (id = ? OR lower(key) = lower(?) OR lower(name) = lower(?)) AND ${visibleSql(viewer)}`,
        people: `SELECT u.id FROM users u LEFT JOIN catalog_profiles c ON c.user_id = u.id
                   WHERE (u.id = ? OR lower(c.username) = lower(?) OR lower(u.email) = lower(?) OR lower(u.name) = lower(?))`,
        types: "SELECT id FROM ticket_types WHERE id = ? OR lower(key) = lower(?) OR lower(name) = lower(?)",
        spaces: `SELECT id FROM spaces WHERE (id = ? OR lower(slug) = lower(?) OR lower(name) = lower(?)) AND ${visibleSql(viewer)}`,
      }[table];
      const args = table === "people" ? [raw, raw, raw, raw] : [raw, raw, raw];
      let rows = (await db.prepare(query).all(...args)) as { id: string }[];
      // Кириллица в нижнем регистре SQLite не сравнивается — дополнительная проверка в JS.
      if (!rows.length && table !== "people") {
        const all = (await db
          .prepare(
            {
              teams: "SELECT id, name FROM feature_teams",
              guilds: "SELECT id, name FROM guilds",
              types: "SELECT id, name FROM ticket_types",
              spaces: "SELECT id, name FROM spaces",
            }[table],
          )
          .all()) as { id: string; name: string }[];
        rows = all.filter((row) => normalize(row.name) === normalize(raw));
      }
      if (!rows.length && table === "people") {
        rows = ((await db.prepare("SELECT id, name FROM users").all()) as { id: string; name: string }[]).filter(
          (row) => normalize(row.name) === normalize(raw),
        );
      }
      if (!rows.length) throw problem("unknown_value", raw, { detail: table });
      rows.forEach((row) => result.add(row.id));
    }
    return [...result];
  }

  const inList = (column: string, list: readonly unknown[]): Sql =>
    list.length ? sql(`${column} IN (${placeholders(list)})`, ...list) : NONE;

  /** Поле с несколькими значениями через json_each: «=» значит «среди значений есть». */
  const jsonHas = (path: string, list: readonly unknown[]): Sql => {
    // These directory references contain string IDs (one value or an array).
    // The operator and expression match tickets_directory_ids_idx. Normalize missing fields before the test
    // so NOT still includes missing values without hiding the operator from the planner.
    if (postgres && list.length && ["$.team", "$.stream", "$.involvedTeams"].includes(path)) {
      return sql(
        "(coalesce(t.field_values::jsonb -> ?::text, 'null'::jsonb) ?| ARRAY[" + placeholders(list) + "]::text[])",
        path.slice(2),
        ...list,
      );
    }
    return list.length
      ? sql(
          `EXISTS (SELECT 1 FROM ${jsonEach(db)}(t.field_values, '${path}') j WHERE j.value IN (${placeholders(list)}))`,
          ...list,
        )
      : NONE;
  };
  const jsonEmpty = (path: string) =>
    sql(
      `NOT EXISTS (SELECT 1 FROM ${jsonEach(db)}(t.field_values, '${path}') j WHERE j.value IS NOT NULL AND j.value <> '')`,
    );
  const teamless = `${jsonExtract(db)}(t.field_values, '$.team') IS NULL`;
  const coordinator = `CASE WHEN ${teamless} THEN ${jsonExtract(db)}(t.field_values, '$.coordinator') END`;
  const activeChild = `c.deleted_at IS NULL AND ${visibleSql(viewer, "c.is_test")}
      AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id = c.id)`;
  const visibleParts = new Map<string, string[]>();
  const maskedPartTeams = new Map<string, boolean>();
  async function parentsWithParts(teams?: readonly string[]): Promise<Sql> {
    const team = `${jsonExtract(db)}(c.field_values, '$.team')`;
    const allowedTeam = teams ? `${team} IN (SELECT value FROM ${jsonEach(db)}(?))` : `${team} IS NOT NULL`;
    const params = teams ? [JSON.stringify(teams)] : [];
    if (ctx.superadmin) {
      return sql(
        `EXISTS (SELECT 1 FROM ticket_parents p JOIN tickets c ON c.id = p.child_id
          WHERE p.parent_id = t.id AND ${activeChild} AND ${allowedTeam})`,
        ...params,
      );
    }
    const cacheKey = teams ? [...teams].sort().join(",") : "*";
    let ids = visibleParts.get(cacheKey);
    if (!ids) {
      const edges = (await db
        .prepare(
          `SELECT p.parent_id AS parent, c.id AS child
          FROM ticket_parents p CROSS JOIN tickets c CROSS JOIN tickets parent
          WHERE c.id = p.child_id AND parent.id = p.parent_id
            AND ${jsonExtract(db)}(parent.field_values, '$.team') IS NULL AND ${activeChild} AND ${allowedTeam}`,
        )
        .all(...params)) as { parent: string; child: string }[];
      const rights = await access.evaluateMany(viewer, [...new Set(edges.map(({ child }) => child))], ctx);
      const seen = await filterSeries(edges, async ({ child }) => {
        const accessToChild = rights.get(child);
        if (accessToChild?.level !== "full") return false;
        const profile = [...accessToChild.profiles].sort().join(",");
        let masked = maskedPartTeams.get(profile);
        if (masked === undefined) {
          masked = (await access.maskedFields(accessToChild.profiles)).has("team");
          maskedPartTeams.set(profile, masked);
        }
        return !masked;
      });
      ids = [...new Set(seen.map(({ parent }) => parent))];
      visibleParts.set(cacheKey, ids);
    }
    return ids.length ? sql(`t.id IN (SELECT value FROM ${jsonEach(db)}(?))`, JSON.stringify(ids)) : NONE;
  }

  const people = (role: string, list: readonly string[]): Sql =>
    role === "reporter"
      ? inList("t.created_by", list)
      : list.length
        ? sql(
            `EXISTS (SELECT 1 FROM ticket_people p WHERE p.ticket_id = t.id AND p.role = ? AND p.user_id IN (${placeholders(list)}))`,
            role,
            ...list,
          )
        : NONE;
  const peopleEmpty = (role: string): Sql =>
    role === "reporter"
      ? sql("t.created_by IS NULL")
      : sql("NOT EXISTS (SELECT 1 FROM ticket_people p WHERE p.ticket_id = t.id AND p.role = ?)", role);
  const ROLE: Record<string, string> = {
    assignee: "assignee",
    watcher: "watcher",
    tester: "tester",
    reviewer: "tester",
    customer: "customer",
    reporter: "reporter",
  };

  /** Сравнение: «=», «in» — набор; «!=», «not in» — его отрицание; «is empty». */
  async function membership(op: string, has: () => Sql | Promise<Sql>, empty: () => Sql | Promise<Sql>): Promise<Sql> {
    switch (op) {
      case "=":
      case "in":
        return has();
      case "is empty":
        return empty();
      case "!=":
      case "not in":
      case "is not empty": {
        const term = await (op === "is not empty" ? empty() : has());
        return sql(`NOT (${term.sql})`, ...term.params);
      }
      default:
        throw problem("operator_not_allowed", op);
    }
  }

  const compare = (column: string, op: string, value: unknown): Sql => {
    const sqlOp = op === "!=" ? "<>" : op;
    if (op === "is empty") return sql(`${column} IS NULL OR ${column} = ''`);
    if (op === "is not empty") return sql(`${column} IS NOT NULL AND ${column} <> ''`);
    return sql(`${column} ${sqlOp} ?`, value);
  };

  /** Даты: дни сравниваются как «YYYY-MM-DD», моменты (created) — по дню UTC. */
  function dateCond(column: string, op: string, value: TqlValue | undefined, moment: boolean): Sql {
    // Instants are millisecond integers. Compare their UTC day independently
    // of the database server timezone. Plain dates can also be empty strings.
    if (op === "is empty") return sql(moment ? `${column} IS NULL` : `${column} IS NULL OR ${column} = ''`);
    if (op === "is not empty")
      return sql(moment ? `${column} IS NOT NULL` : `${column} IS NOT NULL AND ${column} <> ''`);
    const day = !moment
      ? column
      : isPostgresDatabase(db)
        ? `(to_timestamp((${column}) / 1000.0) AT TIME ZONE 'UTC')::date`
        : `date((${column}) / 1000.0, 'unixepoch')`;
    return sql(`${day} ${op === "!=" ? "<>" : op} ?`, date(value as TqlValue));
  }

  const ACTUAL = (category: "in_progress" | "done", fn: "min" | "max") =>
    `(SELECT ${fn}(h.at) FROM ticket_history h JOIN scheme_statuses s ON s.id = ${jsonExtract(db)}(h.to_value, '$.raw')
         WHERE h.ticket_id = t.id AND h.field = 'status' AND s.category = '${category}'
           AND t.type_id <> '${ABSENCE_TYPE_ID}' AND t.history_incomplete = 0)`;
  const DUE_SHIFTS = `CASE WHEN t.history_incomplete = 0 THEN (SELECT count(*) FROM ticket_history h WHERE h.ticket_id = t.id
         AND h.field IN ('endDate', 'values.due_date') AND h.from_value IS NOT NULL AND h.to_value IS NOT NULL) END`;
  const DUE = `coalesce(${jsonExtract(db)}(t.field_values, '$.due_date'), t.end_date)`;

  /** Своё поле типа по системному имени: варианты списка, люди, шкалы — по подписи или id. */
  async function customCond(
    name: string,
    op: string,
    value: TqlValue | undefined,
    values: TqlValue[] | undefined,
  ): Promise<Sql> {
    const field = fields.get(name.toLowerCase());
    const key = field?.key ?? name;
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw problem("unknown_field", name);
    usedCustom.add(key);
    const path = `$.${key}`;
    const list = values ?? (value ? [value] : []);
    const resolve = async (item: TqlValue): Promise<unknown[]> => {
      if (!field) return [item.kind === "number" ? item.value : text(item)];
      const raw = text(item);
      const lookup = async (query: string, ...params: unknown[]) => {
        const rows = ((await db.prepare(query).all(...params)) as { id: string; label: string }[]).filter(
          (row) => row.id === raw || normalize(row.label) === normalize(raw),
        );
        if (!rows.length) throw problem("unknown_value", raw, { detail: field.key });
        return rows.map((row) => row.id);
      };
      switch (field.kind) {
        case "list":
          return await lookup("SELECT id, label FROM ticket_field_options WHERE field_id = ?", field.id);
        case "person":
          return await ids("people", [item]);
        case "estimate": {
          const scale = (await db.prepare("SELECT kind FROM estimate_scales WHERE id = ?").get(field.scale_id)) as
            | { kind: string }
            | undefined;
          if (scale?.kind === "numeric") return [item.kind === "number" ? item.value : Number(raw)];
          return await lookup("SELECT id, label FROM estimate_scale_values WHERE scale_id = ?", field.scale_id);
        }
        case "dimension": {
          const dimension = (await db
            .prepare("SELECT kind, source FROM dimensions WHERE id = ?")
            .get(field.dimension_id)) as { kind: string; source: string | null } | undefined;
          if (dimension?.kind === "list")
            return await lookup("SELECT id, label FROM dimension_options WHERE dimension_id = ?", field.dimension_id);
          return await ids(dimension?.source === "guilds" ? "guilds" : "teams", [item]);
        }
        case "number":
          return [item.kind === "number" ? item.value : Number(raw)];
        case "date":
          return [date(item)];
        default:
          return [raw];
      }
    };
    if (op === "is empty") return jsonEmpty(path);
    if (op === "is not empty") return sql(`NOT (${jsonEmpty(path).sql})`);
    if (op === "~") {
      return sql(
        `EXISTS (SELECT 1 FROM ${jsonEach(db)}(t.field_values, '${path}') j WHERE tql_contains(j.value, ?))`,
        text(value as TqlValue),
      );
    }
    if (op === "=" || op === "in" || op === "!=" || op === "not in") {
      const all = await flatMapSeries(list, resolve);
      return membership(
        op,
        () => jsonHas(path, all),
        () => jsonEmpty(path),
      );
    }
    const [first] = await resolve(value as TqlValue);
    return sql(
      `EXISTS (SELECT 1 FROM ${jsonEach(db)}(t.field_values, '${path}') j WHERE ${typeof first === "number" ? "CAST(j.value AS double precision)" : "j.value"} ${op} ?)`,
      first,
    );
  }

  async function cond(expr: Extract<TqlExpr, { kind: "cond" }>): Promise<Sql> {
    const { op, value } = expr;
    const values = expr.values ?? (value ? [value] : []);
    const info: TqlFieldInfo = tqlField(expr.field) ?? { name: expr.field, kind: "custom" };
    const [base, part] = info.name.split(".");
    if (part) {
      // assignee.guild = GD: исполнитель состоит в колодце (команде).
      const role = ROLE[base as string] ?? null;
      const table = part === "guild" ? "guild_members" : "feature_team_members";
      const column = part === "guild" ? "guild_id" : "team_id";
      const groupIds = async () => await ids(part === "guild" ? "guilds" : "teams", values);
      const personColumn = role === "reporter" ? "t.created_by" : "p.user_id";
      const from =
        role === "reporter"
          ? `FROM ${table} m WHERE m.user_id = t.created_by`
          : `FROM ticket_people p JOIN ${table} m ON m.user_id = p.user_id WHERE p.ticket_id = t.id AND p.role = '${role}'`;
      void personColumn;
      if (!role)
        return membership(
          op,
          () => NONE,
          () => sql("1 = 1"),
        );
      return membership(
        op,
        async () => {
          const list = await groupIds();
          // Under OR PostgreSQL otherwise may probe the correlated person/group join
          // for every candidate ticket. A non-null ticket-ID set permits a hashed
          // membership subplan, while the outer access/mask predicate stays unchanged.
          return list.length
            ? sql(
                postgres && role !== "reporter"
                  ? `t.id IN (SELECT p.ticket_id FROM ticket_people p JOIN ${table} m ON m.user_id = p.user_id
                       WHERE p.role = '${role}' AND m.${column} IN (${placeholders(list)}))`
                  : `EXISTS (SELECT 1 ${from} AND m.${column} IN (${placeholders(list)}))`,
                ...list,
              )
            : NONE;
        },
        () => sql(`NOT EXISTS (SELECT 1 ${from})`),
      );
    }
    switch (info.name) {
      case "key": {
        if (op === "=" || op === "in" || op === "!=" || op === "not in") {
          const keys = values.map((item) => text(item).toUpperCase());
          return membership(
            op,
            () =>
              sql(
                // Resolve aliases once per predicate, including keys of merged cards.
                // A correlated alias lookup scanned the import table for each visible ticket.
                `t.id IN (
                   WITH matched(id) AS (
                     SELECT id FROM tickets WHERE key IN (${placeholders(keys)})
                     UNION ALL SELECT ticket_id FROM import_ticket_aliases WHERE upper(alias) IN (${placeholders(keys)})
                   )
                   SELECT id FROM matched
                   UNION ALL SELECT r.target_id FROM ticket_redirects r JOIN matched m ON m.id = r.source_id
                 )`,
                ...keys,
                ...keys,
              ),
            () => NONE,
          );
        }
        const number = Number(
          text(value as TqlValue)
            .split("-")
            .pop(),
        );
        return sql(`t.number ${op} ?`, number);
      }
      case "type":
        return membership(
          op,
          async () => inList("t.type_id", await ids("types", values)),
          () => NONE,
        );
      case "space":
        return membership(
          op,
          async () => inList("t.space_id", await ids("spaces", values)),
          () => NONE,
        );
      case "status": {
        const names = values.map(text);
        const statusIds = async () => {
          const rows = (
            (await db.prepare("SELECT id, name FROM scheme_statuses").all()) as { id: string; name: string }[]
          ).filter((row) => names.some((name) => normalize(name) === normalize(row.name) || name === row.id));
          if (!rows.length) throw problem("unknown_value", names.join(", "), { detail: "status" });
          return rows.map((row) => row.id);
        };
        return membership(
          op,
          async () => inList("t.status_id", await statusIds()),
          () => NONE,
        );
      }
      case "statusCategory": {
        const categories = values.map((item) => {
          const found = CATEGORY_ALIASES[normalize(text(item)).replace(/\s+/g, " ")];
          if (!found) throw problem("unknown_value", text(item), { detail: "queue, active, done" });
          return found;
        });
        return membership(
          op,
          () =>
            sql(
              "t.status_id IN (SELECT id FROM scheme_statuses WHERE category IN (" + placeholders(categories) + "))",
              ...categories,
            ),
          () => NONE,
        );
      }
      case "resolution": {
        const outcomes = await mapSeries(values, async (item) => {
          const raw = text(item);
          const types = (await db.prepare("SELECT outcomes FROM ticket_types").all()) as { outcomes: string }[];
          const label = types
            .flatMap((row) => JSON.parse(row.outcomes) as { key: string; label: string }[])
            .find(
              (outcome) =>
                normalize(outcome.label) === normalize(raw) || outcome.key.toLowerCase() === raw.toLowerCase(),
            );
          if (!label) throw problem("unknown_value", raw, { detail: "resolution" });
          return label.key;
        });
        return membership(
          op,
          () => inList("t.outcome", outcomes),
          () => sql("t.outcome IS NULL"),
        );
      }
      case "zone": {
        // Стартовое дерево зон R-5.1 по имени статуса: зона включает свои подзоны.
        const statusNames = values.flatMap((item) => {
          const raw = normalize(text(item));
          const zones = STARTER_ZONES.filter((zone) => normalize(zone.key) === raw || normalize(zone.name) === raw);
          if (!zones.length)
            throw problem("unknown_value", text(item), { detail: STARTER_ZONES.map((zone) => zone.key).join(", ") });
          return zones.flatMap((zone) => zoneStatuses(zone.key));
        });
        return membership(
          op,
          () => inList("(SELECT s.name FROM scheme_statuses s WHERE s.id = t.status_id)", statusNames),
          () => NONE,
        );
      }
      case "team":
        return membership(
          op,
          async () => jsonHas("$.team", await ids("teams", values)),
          () => jsonEmpty("$.team"),
        );
      case "stream":
        return membership(
          op,
          async () => jsonHas("$.stream", await ids("guilds", values)),
          () => jsonEmpty("$.stream"),
        );
      case "involvedTeams": {
        usedCustom.add("involvedTeams");
        return membership(
          op,
          async () => {
            const list = await ids("teams", values);
            if (!list.length) return NONE;
            return join(
              [sql(teamless), join([await parentsWithParts(list), jsonHas("$.involvedTeams", list)], " OR ")],
              " AND ",
            );
          },
          async () => {
            const derived = await parentsWithParts();
            return join(
              [
                sql(`NOT (${teamless})`),
                join([sql(`NOT (${derived.sql})`, ...derived.params), jsonEmpty("$.involvedTeams")], " AND "),
              ],
              " OR ",
            );
          },
        );
      }
      case "coordinator":
        usedCustom.add("coordinator");
        return membership(
          op,
          async () => inList(coordinator, await ids("people", values)),
          () => sql(`${coordinator} IS NULL`),
        );
      case "assignee":
      case "watcher":
      case "tester":
      case "reviewer":
      case "customer":
      case "reporter":
        return membership(
          op,
          async () => people(ROLE[info.name] as string, await ids("people", values)),
          () => peopleEmpty(ROLE[info.name] as string),
        );
      case "owner": {
        const { single, shared } = await (ownerLookup ??= featureOwnerSql(db));
        const owners = (peopleIds?: string[]) => {
          const scalar = peopleIds ? inList(single, peopleIds) : sql(`${single} IS NOT NULL`);
          if (!shared.length) return scalar;
          const assignee = peopleIds ? inList("u.id", peopleIds) : sql("1=1");
          const multi = sql(
            `t.type_id IN (${placeholders(shared)}) AND EXISTS (
              SELECT 1 FROM ticket_people p JOIN users u ON u.id=p.user_id
              WHERE p.ticket_id=t.id AND p.role='assignee' AND u.deactivated_at IS NULL AND (${assignee.sql})
            )`,
            ...shared,
            ...assignee.params,
          );
          return single === "NULL" ? multi : join([multi, scalar], " OR ");
        };
        return membership(
          op,
          async () => owners(await ids("people", values)),
          () => {
            const any = owners();
            return sql(`NOT (${any.sql})`, ...any.params);
          },
        );
      }
      case "rework": {
        const raw = normalize(text(value as TqlValue));
        if (!["true", "false", "yes", "no", "да", "нет"].includes(raw))
          throw problem("unknown_value", raw, { detail: "true, false" });
        const active = `(${BUG_DECISION} = 'before_acceptance' AND
            (SELECT s.category FROM scheme_statuses s WHERE s.id = t.status_id) <> 'done')`;
        const yes = ["true", "yes", "да"].includes(raw) !== (op === "!=");
        return sql(yes ? active : `NOT COALESCE(${active}, 0)`);
      }
      case "foundIn":
      case "bugDecision":
      case "fixState": {
        const { column, allowed } = {
          foundIn: {
            column: "(SELECT rw.found_in FROM ticket_rework rw WHERE rw.ticket_id = t.id)",
            allowed: ["test", "after_done"],
          },
          bugDecision: { column: BUG_DECISION, allowed: BUG_DECISIONS },
          fixState: {
            column: "(SELECT rw.fix_state FROM ticket_rework rw WHERE rw.ticket_id = t.id)",
            allowed: ["waiting_fix", "waiting_review"],
          },
        }[info.name];
        return membership(
          op,
          () => {
            const requested = values.map((item) => normalize(text(item)));
            for (const item of requested) {
              if (!(allowed as readonly string[]).includes(item))
                throw problem("unknown_value", item, { detail: allowed.join(", ") });
            }
            return inList(column, requested);
          },
          () => sql(`${column} IS NULL`),
        );
      }
      case "reworkRounds":
        if (["=", "!=", "in", "not in", "is empty", "is not empty"].includes(op)) {
          return membership(
            op,
            () =>
              inList(
                REWORK_ROUNDS,
                values.map((item) => Number(text(item))),
              ),
            () => sql(`${REWORK_ROUNDS} IS NULL`),
          );
        }
        return compare(REWORK_ROUNDS, op, Number(text(value as TqlValue)));
      case "priority": {
        const rank = (item: TqlValue) => {
          const key = priorityFromQuery(text(item));
          if (!key) throw problem("unknown_value", text(item), { detail: PRIORITIES.join(", ") });
          return key;
        };
        if (op === "=" || op === "in" || op === "!=" || op === "not in")
          return membership(
            op,
            () => inList("t.priority", values.map(rank)),
            () => NONE,
          );
        if (op === "is empty") return NONE;
        if (op === "is not empty") return sql("1 = 1");
        const ranks = ["lowest", "low", "normal", "high", "highest"];
        return sql(`${PRIORITY_RANK} ${op} ?`, ranks.indexOf(rank(value as TqlValue)) + 1);
      }
      case "start":
        return dateCond("t.start_date", op, value, false);
      case "due":
        return dateCond(DUE, op, value, false);
      case "created":
        return dateCond("t.created_at", op, value, true);
      case "updated":
        return dateCond("t.updated_at", op, value, true);
      case "actualStart":
        return dateCond(ACTUAL("in_progress", "min"), op, value, true);
      case "actualEnd":
        return dateCond(
          `CASE WHEN (SELECT s.category FROM scheme_statuses s WHERE s.id = t.status_id) = 'done' THEN ${ACTUAL("done", "max")} END`,
          op,
          value,
          true,
        );
      case "dueShifts":
        if (op === "in" || op === "not in") {
          const list = values.map((item) => Number(text(item)));
          return membership(
            op,
            () => inList(DUE_SHIFTS, list),
            () => NONE,
          );
        }
        return compare(DUE_SHIFTS, op, Number(text(value as TqlValue)));
      case "blocked":
      case "archived": {
        const raw = normalize(text(value as TqlValue));
        if (!["true", "false", "yes", "no", "да", "нет"].includes(raw))
          throw problem("unknown_value", raw, { detail: "true, false" });
        const yes = ["true", "yes", "да"].includes(raw) !== (op === "!=");
        if (info.name === "blocked") return sql(yes ? "t.blocked = 1" : "t.blocked = 0");
        return sql(yes ? "t.archived_at IS NOT NULL" : "t.archived_at IS NULL");
      }
      case "legacyNumber": {
        // Find matching numbers first. Redirect them to the live card in one pass,
        // including imported aliases. A correlated union rescanned these per ticket.
        const matches = (condition: Sql) =>
          sql(
            `t.id IN (
            SELECT coalesce(r.target_id,legacy.ticket_id) FROM (
              SELECT id AS ticket_id,legacy_number FROM tickets WHERE legacy_number IS NOT NULL
              UNION ALL SELECT ticket_id,alias FROM import_ticket_aliases
            ) legacy LEFT JOIN ticket_redirects r ON r.source_id=legacy.ticket_id
            WHERE ${condition.sql})`,
            ...condition.params,
          );
        if (op === "~") return matches(sql("tql_contains(legacy.legacy_number, ?)", text(value as TqlValue)));
        if (["in", "not in", "=", "!=", "is empty", "is not empty"].includes(op))
          return membership(
            op,
            () => matches(sql(`legacy.legacy_number IN (${placeholders(values)})`, ...values.map(text))),
            () => {
              const present = matches(sql("legacy.legacy_number IS NOT NULL"));
              return sql(`NOT (${present.sql})`, ...present.params);
            },
          );
        return matches(compare("legacy.legacy_number", op, text(value as TqlValue)));
      }
      case "text": {
        // Полнотекст: ключ, название, описание, старый номер и комментарии (R-2.28). Триграммы — от трёх букв.
        const needle = normalize(text(value as TqlValue)).trim();
        if (!needle) return sql("1 = 1");
        if ([...needle].length < 3)
          return sql(
            "tql_contains(t.key || ' ' || t.title || ' ' || coalesce(t.legacy_number, ''), ?) OR EXISTS (SELECT 1 FROM import_ticket_aliases a WHERE (a.ticket_id = t.id OR a.ticket_id IN (SELECT source_id FROM ticket_redirects WHERE target_id = t.id)) AND tql_contains(a.alias, ?))",
            needle,
            needle,
          );
        // Description sections mirror these legacy searchable fields. Their masks
        // must also gate full-text matches, which otherwise expose hidden values.
        usedCustom.add(DESCRIPTION_SECTIONS);
        const hits = postgres ? matchingCommentTicketIds(needle) : matchingTicketIds(false, needle);
        const direct = postgres ? matchingTicketBody(needle) : null;
        return sql(
          `${direct ? `(${direct.sql}) OR t.id = ANY(ARRAY(` : "t.id IN ("}
               ${hits.sql}
               UNION ALL SELECT r.target_id FROM ticket_redirects r JOIN tickets original ON original.id = r.source_id
                 WHERE tql_contains(original.key || ' ' || coalesce(original.legacy_number, ''), ?)
               UNION ALL SELECT a.ticket_id FROM import_ticket_aliases a WHERE tql_contains(a.alias, ?)
               UNION ALL SELECT r.target_id FROM import_ticket_aliases a JOIN ticket_redirects r ON r.source_id = a.ticket_id
                 WHERE tql_contains(a.alias, ?))${direct ? ")" : ""}`,
          ...(direct?.params ?? []),
          ...hits.params,
          needle,
          needle,
          needle,
        );
      }
      case "estimate":
        return await customCond("size", op, value, expr.values);
      default:
        // Поля других карточек (owner, rework…) и свои поля типа — по системному имени в значениях.
        if (info.kind === "bool") {
          const raw = normalize(text(value as TqlValue));
          const yes = ["true", "yes", "да"].includes(raw) !== (op === "!=");
          return sql(
            yes
              ? `CAST(${jsonExtract(db)}(t.field_values, '$.${info.name}') AS TEXT) IN ('1', 'true')`
              : `coalesce(CAST(${jsonExtract(db)}(t.field_values, '$.${info.name}') AS TEXT), '0') NOT IN ('1', 'true')`,
          );
        }
        return await customCond(info.name, op, value, expr.values);
    }
  }

  async function pred(expr: Extract<TqlExpr, { kind: "pred" }>): Promise<Sql> {
    const [first, second] = expr.args;
    switch (expr.name) {
      case "aged":
        return sql(AGED_SQL, Date.now());
      case "overloaded":
        return sql(
          `(EXISTS (SELECT 1 FROM scheme_statuses s WHERE s.id=t.status_id AND ${LOAD_WIP})
             AND EXISTS (SELECT 1 FROM ticket_people wp JOIN ${jsonEach(db)}(?) w ON w.value=wp.user_id WHERE wp.ticket_id=t.id AND wp.role IN ('assignee','tester')))`,
          JSON.stringify(await overloadedPersonIds(db, viewer.isTest, viewer)),
        );
      case "childrenOf":
        return sql(
          "t.id IN (SELECT child_id FROM ticket_parents WHERE parent_id = ?)",
          await ticketByKey(first as TqlValue),
        );
      case "parentsOf":
        return sql(
          "t.id IN (SELECT parent_id FROM ticket_parents WHERE child_id = ?)",
          await ticketByKey(first as TqlValue),
        );
      case "branch":
        return sql(
          "t.id IN (SELECT descendant_id FROM ticket_closure WHERE ancestor_id = ?)",
          await ticketByKey(first as TqlValue),
        );
      case "causedBy":
        return sql(
          `t.id IN (SELECT l.to_id FROM ticket_links l JOIN link_types ty ON ty.id = l.type_id
               WHERE ty.key = 'causes' AND l.from_id = ?)`,
          await ticketByKey(first as TqlValue),
        );
      case "linkedTo": {
        const id = await ticketByKey(first as TqlValue);
        if (!second) {
          return sql(
            "t.id IN (SELECT to_id FROM ticket_links WHERE from_id = ? UNION SELECT from_id FROM ticket_links WHERE to_id = ?)",
            id,
            id,
          );
        }
        const raw = text(second);
        const types = (
          (await db.prepare("SELECT id, key, name, inverse_name FROM link_types").all()) as {
            id: string;
            key: string;
            name: string;
            inverse_name: string;
          }[]
        ).filter(
          (row) =>
            row.id === raw ||
            row.key.toLowerCase() === raw.toLowerCase() ||
            normalize(row.name) === normalize(raw) ||
            normalize(row.inverse_name) === normalize(raw),
        );
        if (!types.length) throw problem("unknown_value", raw, { detail: "link type" });
        const list = types.map((row) => row.id);
        return sql(
          `t.id IN (SELECT to_id FROM ticket_links WHERE from_id = ? AND type_id IN (${placeholders(list)})
              UNION SELECT from_id FROM ticket_links WHERE to_id = ? AND type_id IN (${placeholders(list)}))`,
          id,
          ...list,
          id,
          ...list,
        );
      }
      case "boardSelection": {
        const token = text(first as TqlValue);
        const snapshot = (await db
          .prepare(
            "SELECT s.ticket_ids,s.actor_id,s.expires_at,b.owner_id,b.space_id,b.is_test FROM board_selection_snapshots s JOIN boards b ON b.id=s.board_id WHERE s.id=?",
          )
          .get(token)) as
          | {
              ticket_ids: string;
              actor_id: string;
              expires_at: number;
              owner_id: string | null;
              space_id: string | null;
              is_test: number;
            }
          | undefined;
        if (!snapshot || snapshot.expires_at <= Date.now() || (snapshot.is_test && !viewer.isTest))
          throw problem("unknown_value", token, { detail: "selection unavailable or expired" });
        const visible = await tickets.access.visibleSpaceIds(viewer, ctx);
        if (
          snapshot.owner_id
            ? snapshot.owner_id !== viewer.id
            : !snapshot.space_id || (visible !== "all" && !visible.has(snapshot.space_id))
        )
          throw problem("unknown_value", token, { detail: "selection unavailable or expired" });
        return sql(`t.id IN (SELECT value FROM ${jsonEach(db)}(?))`, snapshot.ticket_ids);
      }
      case "parentTrace":
        return sql(
          "t.id IN (SELECT child_id FROM parent_traces WHERE parent_key = ?)",
          text(first as TqlValue).toUpperCase(),
        );
      default: {
        const fn = tqlFunction(expr.name);
        throw problem(
          fn?.pending ? "not_available" : "unknown_function",
          `${expr.name}()`,
          fn?.pending ? { detail: fn.pending } : {},
        );
      }
    }
  }

  async function where(expr: TqlExpr): Promise<Sql> {
    switch (expr.kind) {
      case "cond":
        return await cond(expr);
      case "pred":
        return await pred(expr);
      case "and":
        return join(await mapSeries(expr.items, where), " AND ");
      case "or":
        return join(await mapSeries(expr.items, where), " OR ");
      case "not": {
        const inner = await where(expr.item);
        return sql(`NOT (${inner.sql})`, ...inner.params);
      }
      case "group":
        return await where(expr.item);
    }
  }

  function order(items: readonly TqlOrder[]): string {
    if (!items.length) return "t.number DESC";
    const column = (field: string) => {
      switch (field) {
        case "key":
          return "t.number";
        case "created":
          return "t.created_at";
        case "updated":
          return "t.updated_at";
        case "due":
          return DUE;
        case "start":
          return "t.start_date";
        case "priority":
          return PRIORITY_RANK;
        case "status":
          return "(SELECT s.name FROM scheme_statuses s WHERE s.id = t.status_id)";
        case "statusCategory":
          return "(SELECT CASE s.category WHEN 'queue' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END FROM scheme_statuses s WHERE s.id = t.status_id)";
        case "type":
          return "(SELECT ty.name FROM ticket_types ty WHERE ty.id = t.type_id)";
        case "space":
          return "(SELECT sp.name FROM spaces sp WHERE sp.id = t.space_id)";
        case "team":
          return `(SELECT ft.name FROM feature_teams ft WHERE ft.id = ${jsonExtract(db)}(t.field_values, '$.team'))`;
        case "legacyNumber":
          return "t.legacy_number";
        case "dueShifts":
          return DUE_SHIFTS;
        case "reworkRounds":
          return REWORK_ROUNDS;
        case "actualStart":
          return ACTUAL("in_progress", "min");
        case "actualEnd":
          return ACTUAL("done", "max");
        default: {
          const key = fields.get(field.toLowerCase())?.key ?? field;
          if (!/^[A-Za-z0-9_]+$/.test(key)) throw problem("not_sortable", field);
          usedCustom.add(key);
          const expression = `${jsonExtract(db)}(t.field_values, '$.${key}')`;
          return fields.get(field.toLowerCase())?.kind === "number"
            ? `CAST(${expression} AS double precision)`
            : expression;
        }
      }
    };
    // Пустые значения — в конце при любом направлении.
    return [
      ...items.map((item) => `${column(item.field)} IS NULL, ${column(item.field)} ${item.dir.toUpperCase()}`),
      "t.number DESC",
    ].join(", ");
  }

  return { where, order, usedCustom, customNames: () => [...fields.values()].map((field) => field.key) };
}
