import { json, placeholders } from "../ticket-types/common.js";
import { randomUUID } from "node:crypto";
import { DESCRIPTION_SECTIONS } from "../access/field-masks.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { jsonEach } from "../db/product-sql.js";
import { filterSeries, mapSeries } from "../db/series.js";
import { compileTql } from "./tql-compiler.js";
import { selectAccessiblePage, type VisibleBatch } from "./tql-selection.js";

import {
  PRIORITIES,
  STARTER_ZONES,
  TqlError,
  printTql,
  searchToTql,
  tqlMentions,
  type SavedFilter,
  type SavedFilterInput,
  type SearchResult,
  type TicketSummary,
  type TqlProblem,
  type TqlQuery,
  type TqlVocabulary,
} from "@yourtask/contracts";
import type { TicketAccess, ViewerContext } from "../access/service.js";
import { type UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { searchQueue, type SearchBatch, type SearchPage } from "./search-queue.js";
import { createdAsTest, visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { ABSENCE_REASON, ABSENCE_TYPE_ID, canReadAbsenceReason } from "./absence.js";
import type { TicketService } from "./service.js";
import { SUMMARY_COLUMNS, type SummaryRow } from "./ticket-row.js";

/**
 * Исполнение TQL (R-2.28, R-5.3; YT-15, docs/adr/0021). Разбирает запрос общий разборщик из contracts;
 * здесь дерево превращается в SQL по таблице тикетов, затем результат проходит через права зрителя (R-2.20):
 * скрытые не попадают ни в выдачу, ни в счётчик. «Только заголовок» по условиям не ищется — иначе запрос
 * раскрывал бы скрытое содержимое; поле под маской — тоже.
 */
type Sql = { sql: string; params: unknown[] };
const sql = (text: string, ...params: unknown[]): Sql => ({ sql: text, params });
const normalize = (text: string) => text.toLocaleLowerCase("ru").replace(/ё/g, "е");

interface CustomField {
  id: string;
  key: string;
  kind: string;
  scale_id: string | null;
  dimension_id: string | null;
}

const registered = new WeakSet<Database>();

export function tqlService(db: Database, tickets: TicketService) {
  const schedule = searchQueue(db);
  const recentPages = new Map<string, SearchPage>();
  const postgres = isPostgresDatabase(db);
  const localChanges = postgres ? undefined : db.prepare("SELECT total_changes()").pluck();
  let pageRevision = "";

  const { access } = tickets;
  if (!postgres && !registered.has(db)) {
    // Подстрока без учёта регистра для кириллицы («~» по legacyNumber и своим текстовым полям).
    db.function("tql_contains", { deterministic: true }, (haystack: unknown, needle: unknown) =>
      haystack === null || needle === null
        ? 0
        : normalize(String(haystack)).includes(normalize(String(needle)))
          ? 1
          : 0,
    );
    registered.add(db);
  }

  const customFields = async () =>
    (await db.prepare("SELECT id, key, kind, scale_id, dimension_id FROM ticket_fields").all()) as CustomField[];

  const compiler = (viewer: UserRow, ctx: ViewerContext) => compileTql(db, tickets, viewer, ctx);

  /** Разбор строки поиска с нашими своими полями; ошибка — 400 tql_invalid с местом и подсказкой. */
  async function parse(input: string): Promise<TqlQuery> {
    try {
      return searchToTql(input, { customFields: (await customFields()).map((field) => field.key) });
    } catch (error) {
      if (error instanceof TqlError) throw invalid(error.problem);
      throw error;
    }
  }

  const invalid = (problemDetail: TqlProblem) =>
    new AppError(400, "tql_invalid", `The query has an error: ${problemDetail.code}`, undefined, {
      tql: problemDetail,
    });

  /**
   * Тикеты, подходящие под запрос и видимые зрителю (R-2.20), в порядке запроса.
   * С условием «только заголовок» не находится, поле под маской — тоже.
   */
  async function match(
    viewer: UserRow,
    query: TqlQuery,
    options: {
      spaceId?: string | undefined;
      archived?: "exclude" | "include" | "only" | undefined;
      ctx?: ViewerContext;
      page?: { offset: number; limit: number };
      batch?: SearchBatch | undefined;
      /** An unordered, transaction-scoped scan for a complete report. */
      visit?: VisibleBatch;
      fullOnly?: boolean;
      /** Board-only: count old Done separately, before applying the page limit. */
      doneBefore?: number;
    },
  ): Promise<{ ids: string[]; accs: Map<string, TicketAccess>; total: number; hiddenDone: number }> {
    const ctx = options.ctx ?? (await access.context(viewer));
    if (options.visit && options.page) throw new Error("Cannot paginate a full scan");
    const compile = await compiler(viewer, ctx);
    let condition: Sql;
    let orderSql: string;
    try {
      condition = query.where ? await compile.where(query.where) : sql("1 = 1");
      orderSql = compile.order(query.orderBy);
    } catch (error) {
      if (error instanceof TqlError) throw invalid(error.problem);
      throw error;
    }
    // Архив скрыт, пока запрос не говорит об archived (R-2.11).
    const archived = tqlMentions(query.where, "archived")
      ? "1 = 1"
      : options.archived === "only"
        ? "t.archived_at IS NOT NULL"
        : options.archived === "include"
          ? "1 = 1"
          : "t.archived_at IS NULL";
    const space = options.spaceId ? (await requireVisibleSpace(db, viewer, options.spaceId, ctx)).id : null;
    // The deletion index is almost unselective for live data. Unary + preserves IS NULL
    // semantics while allowing SQLite to use candidate IDs or the requested ordering instead.
    const readScope =
      options.page && !compile.usedCustom.has(ABSENCE_REASON)
        ? await access.sqlReadScope(
            ctx,
            compile.usedCustom,
            query.where !== null || !!options.fullOnly,
            !!options.batch,
          )
        : null;
    // Redirect sources are unique and non-null. PostgreSQL can hash the small
    // source set once instead of probing its primary key for every text hit.
    const canonical = postgres
      ? "t.id NOT IN (SELECT source_id FROM ticket_redirects)"
      : "NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id)";
    const fromBase = `FROM tickets t WHERE +t.deleted_at IS NULL AND ${canonical} AND ${archived} AND ${visibleSql(viewer, "t.is_test")}
           ${space ? "AND t.space_id = ?" : ""} AND (${condition.sql})
           ${readScope ? `AND (${readScope.sql})` : ""}`;
    const params = [...(space ? [space] : []), ...condition.params, ...(readScope?.params ?? [])];
    const oldDone =
      options.doneBefore === undefined
        ? null
        : `t.status_changed_at < ? AND EXISTS (SELECT 1 FROM scheme_statuses bs WHERE bs.id = t.status_id AND bs.category = 'done')`;
    const from = oldDone ? `${fromBase} AND NOT (${oldDone})` : fromBase;
    const pageParams = oldDone ? [...params, options.doneBefore] : params;
    // Count/page before evaluating rights only with a proof from the access service. A reason of
    // absence has an additional per-ticket privacy rule and always uses the ordinary path.
    if (options.page && readScope) {
      const { limit, offset } = options.page;
      const signature = () => JSON.stringify([from, pageParams, orderSql, limit, offset]);
      let revision: string | undefined;
      if (!postgres && !db.inTransaction && limit > 0 && limit <= 200) {
        // data_version detects other connections; total_changes detects writes via this connection.
        // Never reuse results inside a transaction, where the reads may see uncommitted changes.
        revision = `${await db.pragma("data_version", { simple: true })}:${await localChanges!.get()}`;
        if (revision !== pageRevision) {
          recentPages.clear();
          pageRevision = revision;
        }
      }
      const cacheKey = revision === undefined ? undefined : `${revision}:${signature()}`;
      let result = cacheKey === undefined ? undefined : recentPages.get(cacheKey);
      if (!result) {
        const read = async () => {
          // A separate count repeats the full membership and text predicates. Use the unique
          // ticket number in the window, then look up only the requested rows. Retain the
          // normal large-page path for boards and custom sorting, including title-only rules.
          const byNumber = query.orderBy.length === 0 && limit <= 200;
          const pageSql = byNumber
            ? `SELECT ticket.id, selected.total FROM (
                 SELECT t.number, count(*) OVER () AS total ${from} ORDER BY ${orderSql} LIMIT ? OFFSET ?
               ) selected JOIN tickets ticket ON ticket.number = selected.number
               ORDER BY selected.number DESC`
            : `SELECT t.id${postgres ? ", count(*) OVER () AS total" : ""} ${from} ORDER BY ${orderSql} LIMIT ? OFFSET ?`;
          const page = (await db.prepare(pageSql).all(...pageParams, limit, offset)) as {
            id: string;
            total?: number;
          }[];
          const total =
            page[0]?.total ??
            ((postgres || byNumber) && !offset && limit > 0
              ? 0
              : ((await db.prepare(`SELECT count(*) AS total ${from}`).get(...pageParams)) as { total: number }).total);
          const hiddenDone = oldDone
            ? (
                (await db
                  .prepare(`SELECT count(*) AS total ${fromBase} AND (${oldDone})`)
                  .get(...params, options.doneBefore)) as { total: number }
              ).total
            : 0;
          return { total, ids: page.map(({ id }) => id), hiddenDone };
        };
        result = options.batch ? await options.batch.page(cacheKey ?? signature(), read) : await read();
        // A slower concurrent reader must not repopulate the next revision's cache.
        if (cacheKey !== undefined && revision === pageRevision) {
          if (recentPages.size === 24) recentPages.delete(recentPages.keys().next().value!);
          recentPages.set(cacheKey, result);
        }
      }
      const { total, hiddenDone } = result;
      const ids = result.ids.slice();
      return { ids, total, hiddenDone, accs: await access.evaluateMany(viewer, ids, ctx) };
    }
    // ACLs cannot always be expressed in SQL. Stream narrow candidate batches and keep
    // only the requested page's rights; never retain every candidate or full ticket row.
    const filtered = query.where !== null;
    const maskCache = new Map<string, Set<string>>();
    const sectionKeys = new Map<string, string[]>();
    const masked = async (id: string, acc: TicketAccess) => {
      if (!compile.usedCustom.size) return false;
      const key = [...acc.profiles].sort().join(",");
      let hidden = maskCache.get(key);
      if (!hidden) {
        hidden = await access.maskedFields(acc.profiles);
        maskCache.set(key, hidden);
      }
      return [...compile.usedCustom].some((field) =>
        field === DESCRIPTION_SECTIONS
          ? (sectionKeys.get(id) ?? []).some((section) => hidden.has(section))
          : hidden.has(field),
      );
    };
    const usesAbsenceReason = compile.usedCustom.has(ABSENCE_REASON);
    const scan = () =>
      selectAccessiblePage({
        db,
        from: fromBase,
        params,
        orderSql,
        oldDone,
        doneBefore: options.doneBefore,
        page: options.page,
        visit: options.visit,
        evaluate: async (ids) => {
          sectionKeys.clear();
          if (compile.usedCustom.has(DESCRIPTION_SECTIONS) && ids.length) {
            const rows = (await db
              .prepare(`SELECT id,description_sections FROM tickets WHERE id IN (${placeholders(ids)})`)
              .all(...ids)) as { id: string; description_sections: string }[];
            for (const row of rows)
              sectionKeys.set(row.id, Object.keys(json<Record<string, string>>(row.description_sections, {})));
          }
          return access.evaluateMany(viewer, ids, ctx);
        },
        accepts: async (id, typeId, acc) => {
          if (acc.level === "none" || ((filtered || options.fullOnly) && acc.level !== "full")) return false;
          if (
            usesAbsenceReason &&
            typeId === ABSENCE_TYPE_ID &&
            !(await canReadAbsenceReason(db, viewer, id, acc.rights))
          )
            return false;
          return !(await masked(id, acc));
        },
      });
    return options.batch ? options.batch.scan(scan) : scan();
  }

  /** Evaluate every board filter in one bounded scan of the displayed page. */
  async function matchCandidates(
    viewer: UserRow,
    inputs: readonly string[],
    ids: readonly string[],
    ctx: ViewerContext,
    accs: ReadonlyMap<string, TicketAccess>,
  ) {
    if (!inputs.length) return [];
    if (!ids.length) return inputs.map(() => [] as string[]);
    const compile = await compiler(viewer, ctx);
    const predicates: { condition: Sql; fields: Set<string>; filtered: boolean }[] = [];
    for (const input of inputs) {
      const query = await parse(input);
      compile.usedCustom.clear();
      try {
        const condition = query.where ? await compile.where(query.where) : sql("1 = 1");
        predicates.push({ condition, fields: new Set(compile.usedCustom), filtered: query.where !== null });
      } catch (error) {
        if (error instanceof TqlError) throw invalid(error.problem);
        throw error;
      }
    }
    const rows = (await db
      .prepare(
        `SELECT t.id, t.type_id, t.description_sections, ${predicates
          .map(({ condition }, i) => `CASE WHEN (${condition.sql}) THEN 1 ELSE 0 END AS hit_${i}`)
          .join(", ")}
       FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value ORDER BY j.key`,
      )
      .all(...predicates.flatMap(({ condition }) => condition.params), JSON.stringify(ids))) as {
      id: string;
      type_id: string;
      [key: string]: unknown;
    }[];
    const hits = inputs.map(() => [] as string[]);
    const profilesByKey = new Map<string, Set<string>>();
    for (const id of ids) {
      const profiles = accs.get(id)?.profiles;
      if (profiles) profilesByKey.set([...profiles].sort().join(","), profiles);
    }
    const masks = await access.maskedFieldsFor(profilesByKey);
    for (const row of rows) {
      const acc = accs.get(row.id);
      if (!acc || acc.level === "none") continue;
      const hidden = masks.get([...acc.profiles].sort().join(","))!;
      for (const [i, predicate] of predicates.entries()) {
        if (!row[`hit_${i}`] || (predicate.filtered && acc.level !== "full")) continue;
        if (
          [...predicate.fields].some((field) =>
            field === DESCRIPTION_SECTIONS
              ? Object.keys(json<Record<string, string>>(row.description_sections as string, {})).some((section) =>
                  hidden.has(section),
                )
              : hidden.has(field),
          )
        )
          continue;
        if (
          predicate.fields.has(ABSENCE_REASON) &&
          row.type_id === ABSENCE_TYPE_ID &&
          !(await canReadAbsenceReason(db, viewer, row.id, acc.rights))
        )
          continue;
        hits[i]!.push(row.id);
      }
    }
    return hits;
  }

  const service = {
    parse,
    match,
    matchCandidates,

    /** Словарь для чипов и автодополнения: значения полей — системное имя и отображаемое (R-5.3). */
    async vocabulary(viewer: UserRow): Promise<TqlVocabulary> {
      const named = (rows: { key: string | null; name: string }[]) =>
        rows.map((row) => ({ name: row.key || row.name, label: row.name }));
      const people = (
        (await db
          .prepare(
            `SELECT u.name, c.username FROM users u LEFT JOIN catalog_profiles c ON c.user_id = u.id
             WHERE u.deactivated_at IS NULL AND ${visibleSql(viewer, "u.is_test")} ORDER BY lower(u.name)`,
          )
          .all()) as { name: string; username: string | null }[]
      ).map((row) => ({ name: row.username ?? row.name, label: row.name }));
      const statuses = [
        ...new Set(
          ((await db.prepare("SELECT name FROM scheme_statuses ORDER BY position").all()) as { name: string }[]).map(
            (row) => row.name,
          ),
        ),
      ];
      const outcomes = new Map<string, string>();
      for (const row of (await db.prepare("SELECT outcomes FROM ticket_types").all()) as { outcomes: string }[]) {
        for (const outcome of JSON.parse(row.outcomes) as { key: string; label: string }[])
          outcomes.set(outcome.key, outcome.label);
      }
      const spaces = await filterSeries(
        (await db
          .prepare(`SELECT slug, name, id FROM spaces WHERE ${visibleSql(viewer)} ORDER BY lower(name)`)
          .all()) as {
          slug: string;
          name: string;
          id: string;
        }[],
        async (row) => {
          try {
            await requireVisibleSpace(db, viewer, row.id);
            return true;
          } catch {
            return false;
          }
        },
      );
      return {
        customFields: await mapSeries(await customFields(), async (field) => ({
          key: field.key,
          name: ((await db.prepare("SELECT name FROM ticket_fields WHERE id = ?").get(field.id)) as { name: string })
            .name,
          kind: field.kind,
        })),
        values: {
          type: named(
            (await db.prepare("SELECT key, name FROM ticket_types ORDER BY name").all()) as {
              key: string;
              name: string;
            }[],
          ),
          status: statuses.map((name) => ({ name, label: name })),
          statusCategory: [
            { name: "queue", label: "queue" },
            { name: "active", label: "active" },
            { name: "done", label: "done" },
          ],
          resolution: [...outcomes].map(([name, label]) => ({ name, label })),
          zone: STARTER_ZONES.map((zone) => ({ name: zone.key, label: zone.name })),
          space: spaces.map((row) => ({ name: row.slug, label: row.name })),
          team: named(
            (await db
              .prepare(`SELECT key, name FROM feature_teams WHERE ${visibleSql(viewer)} ORDER BY lower(name)`)
              .all()) as {
              key: string | null;
              name: string;
            }[],
          ),
          guild: named(
            (await db
              .prepare(`SELECT key, name FROM guilds WHERE ${visibleSql(viewer)} ORDER BY lower(name)`)
              .all()) as {
              key: string | null;
              name: string;
            }[],
          ),
          person: people,
          priority: [...PRIORITIES].reverse().map((name) => ({ name, label: name })),
          bool: [
            { name: "true", label: "true" },
            { name: "false", label: "false" },
          ],
          linkType: named(
            (await db.prepare("SELECT key, name FROM link_types ORDER BY name").all()) as {
              key: string;
              name: string;
            }[],
          ),
        },
      };
    },

    async search(
      viewer: UserRow,
      input: { q: string; spaceId?: string; limit?: number; offset?: number },
    ): Promise<SearchResult<TicketSummary & { spaceId: string }>> {
      const started = performance.now();
      const query = await parse(input.q);
      return schedule(JSON.stringify([input.q, input.spaceId, input.limit, input.offset]), async (batch) => {
        const offset = input.offset ?? 0;
        const {
          ids: page,
          accs,
          total,
        } = await match(viewer, query, {
          batch,
          spaceId: input.spaceId,
          page: { offset, limit: input.limit ?? 100 },
        });
        const rows = page.length
          ? ((await db
              .prepare(
                `SELECT ${SUMMARY_COLUMNS} FROM tickets t JOIN ${jsonEach(db)}(?) j ON j.value = t.id ORDER BY j.key`,
              )
              .all(JSON.stringify(page))) as SummaryRow[])
          : [];
        const items = (await tickets.summaries(viewer, rows, accs)).map((item, index) => ({
          ...item,
          spaceId: rows[index]!.space_id,
        }));
        return {
          items,
          total,
          query: printTql(query),
          tree: query,
          tookMs: Math.round(performance.now() - started),
        };
      });
    },

    // ---- Сохранённые фильтры ----

    async filters(viewer: UserRow, spaceId?: string, filterId?: string): Promise<SavedFilter[]> {
      const ctx = await access.context(viewer);
      const visibleSpaces = await access.visibleSpaceIds(viewer, ctx);
      const rows = (await db
        .prepare(
          `SELECT f.*, u.name AS owner_name, s.id IS NOT NULL AS subscribed
           FROM saved_filters f LEFT JOIN users u ON u.id = f.owner_id
           LEFT JOIN filter_subscriptions s ON s.filter_id = f.id AND s.user_id = ?
           WHERE f.dashboard_widgets IS NULL AND ${visibleSql(viewer, "f.is_test")} AND (f.owner_id = ? OR f.shared = 1)
             AND (f.shared=0 OR f.space_id IS NULL OR EXISTS(
               SELECT 1 FROM spaces sp WHERE sp.id=f.space_id AND ${visibleSql(viewer, "sp.is_test")}
             ))
             ${spaceId ? "AND (f.space_id = ? OR f.shared = 0)" : ""}
             ${filterId ? "AND f.id = ?" : ""}
           ORDER BY f.shared DESC, lower(f.name)`,
        )
        .all(viewer.id, viewer.id, ...(spaceId ? [spaceId] : []), ...(filterId ? [filterId] : []))) as FilterRow[];
      return await mapSeries(
        rows.filter((row) => {
          if (row.space_id && ctx.deletedSpaces?.has(row.space_id)) return false;
          if (!row.shared || !row.space_id) return row.owner_id === viewer.id;
          return visibleSpaces === "all" || visibleSpaces.has(row.space_id);
        }),
        async (row) => await toFilter(viewer, row, ctx),
      );
    },

    async saveFilter(viewer: UserRow, input: SavedFilterInput, id?: string): Promise<SavedFilter> {
      const ctx = await access.context(viewer);
      const name = input.name.trim();
      if (!name) {
        throw new AppError(400, "validation_failed", "Name the filter", [{ field: "name", message: "required" }]);
      }
      // Тот же разборщик: сломанный запрос не сохраняется.
      const query = printTql(await parse(input.query));
      const shared = Boolean(input.shared);
      const spaceId = shared ? (input.spaceId ?? null) : (input.spaceId ?? null);
      if (shared) {
        if (!spaceId) {
          throw new AppError(400, "validation_failed", "A filter for everyone belongs to a space", [
            { field: "spaceId", message: "choose a space" },
          ]);
        }
        await requireVisibleSpace(db, viewer, spaceId);
        if (!(await access.spaceRights(viewer, spaceId, ctx)).has("boards_space")) {
          throw new AppError(403, "forbidden", "Saving filters for everyone needs the «Configure space boards» right", [
            { field: "shared", message: "the «boards_space» right is missing" },
          ]);
        }
      } else if (spaceId) await requireVisibleSpace(db, viewer, spaceId);
      const now = Date.now();
      if (id) {
        const current = (await db
          .prepare("SELECT * FROM saved_filters WHERE id = ? AND dashboard_widgets IS NULL")
          .get(id)) as FilterRow | undefined;
        if (!current || !(await toFilter(viewer, { ...current, owner_name: null }, ctx)).canEdit) {
          throw new AppError(404, "not_found", "Filter not found");
        }
        await db
          .prepare(
            "UPDATE saved_filters SET name = ?, query = ?, shared = ?, space_id = ?, updated_at = ? WHERE id = ?",
          )
          .run(name, query, Number(shared), spaceId, now, id);
      } else {
        id = randomUUID();
        await db
          .prepare(
            `INSERT INTO saved_filters (id, name, query, owner_id, space_id, shared, is_test, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(id, name, query, viewer.id, spaceId, Number(shared), createdAsTest(viewer), now, now);
      }
      return (await service.filters(viewer, undefined, id))[0] as SavedFilter;
    },

    async deleteFilter(viewer: UserRow, id: string) {
      const current = (await db
        .prepare("SELECT * FROM saved_filters WHERE id = ? AND dashboard_widgets IS NULL")
        .get(id)) as FilterRow | undefined;
      if (
        !current ||
        !(await toFilter(viewer, { ...current, owner_name: null }, await access.context(viewer))).canEdit
      ) {
        throw new AppError(404, "not_found", "Filter not found");
      }
      await db.prepare("DELETE FROM saved_filters WHERE id = ?").run(id);
    },
  };

  interface FilterRow {
    id: string;
    name: string;
    query: string;
    owner_id: string | null;
    owner_name: string | null;
    space_id: string | null;
    shared: number;
    updated_at: number;
    subscribed?: number;
  }

  /** Shared filters follow the current board permission, including after an author's role changes. */
  async function toFilter(viewer: UserRow, row: FilterRow, ctx: ViewerContext): Promise<SavedFilter> {
    const canEdit =
      row.shared === 1
        ? Boolean(row.space_id && (await access.spaceRights(viewer, row.space_id, ctx)).has("boards_space"))
        : row.owner_id === viewer.id;
    return {
      id: row.id,
      name: row.name,
      query: row.query,
      spaceId: row.space_id,
      shared: row.shared === 1,
      owner: row.owner_id ? { id: row.owner_id, name: row.owner_name ?? "" } : null,
      canEdit: !(row.space_id && ctx.deletedSpaces?.has(row.space_id)) && canEdit,
      updatedAt: new Date(row.updated_at).toISOString(),
      subscribed: Boolean(row.subscribed),
    };
  }

  return service;
}

export type TqlService = ReturnType<typeof tqlService>;
