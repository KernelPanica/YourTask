import { mapSeries } from "../db/series.js";
import {
  computeProgress,
  datesRollup,
  DAYS_SCALE_KEY,
  DEFAULT_ROLLUPS,
  estimateIn,
  rollupEstimates,
  statusRollup,
  type ChecklistItem,
  type Estimate,
  type RollupSettings,
  type ScaledRange,
  type StatusCategory,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { json, placeholders } from "../ticket-types/common.js";
import { scaleService } from "../ticket-types/scales.js";
import type { HistoryActor, historyService } from "./history.js";
import type { TreeStore } from "./tree.js";
import { notifyShared } from "./shared-meta.js";

/**
 * Свёртки (R-2.12; YT-10, docs/adr/0016): родитель сам знает статус, прогресс, даты и сумму оценок по детям.
 * Считаются для всех детей, включая недоступных зрителю (R-2.17); результат хранится у тикета.
 * Пересчёт идёт снизу вверх по предкам изменённых тикетов в той же транзакции, что и изменение.
 */
interface Row {
  id: string;
  live: number;
  type_id: string;
  space_id: string;
  status_id: string;
  outcome: string | null;
  checklist: string;
  field_values: string;
  start_date: string | null;
  end_date: string | null;
  rollup_start: string | null;
  rollup_end: string | null;
  rollup_estimates: string;
  progress_done: number | null;
  progress_total: number | null;
  progress_percent: number | null;
  close_suggested: number;
  category: StatusCategory;
  rollups: string;
}

/** Внутренний зритель для справочников (шкалы, конвертер): видит всё, ничего не меняет. */
const SYSTEM_VIEWER = { id: "system", role: "superadmin", isTest: true } as unknown as UserRow;

export const ROLLUP_ACTOR: HistoryActor = { id: null, name: null, source: "system", detail: "rollup" };

export function rollupService(db: Database, tree: TreeStore, history: ReturnType<typeof historyService>) {
  const scales = scaleService(db);
  const estimateFields = db.prepare(
    `SELECT f.key, f.scale_id AS "scaleId" FROM ticket_type_fields tf JOIN ticket_fields f ON f.id = tf.field_id
     WHERE tf.type_id = ? AND f.kind = 'estimate' AND f.scale_id IS NOT NULL ORDER BY tf.position`,
  );
  const inProgressStatus = db.prepare(
    `SELECT ss.id FROM scheme_statuses ss JOIN status_schemes sc ON sc.id = ss.scheme_id
     WHERE sc.type_id = ? AND (sc.space_id = ? OR sc.space_id IS NULL) AND ss.category = 'in_progress'
     ORDER BY sc.space_id IS NULL, ss.position LIMIT 1`,
  );

  // Each recomputation must see its own scale settings, even if concurrent edits overlap.
  function estimateCatalog() {
    const fieldsCache = new Map<string, { key: string; scaleId: string }[]>();
    let scaleCache: Awaited<ReturnType<typeof scales.list>> | null = null;
    const converterCache = new Map<string, Awaited<ReturnType<typeof scales.converter>>>();
    const fieldsOf = async (typeId: string) => {
      let found = fieldsCache.get(typeId);
      if (!found) {
        found = (await estimateFields.all(typeId)) as { key: string; scaleId: string }[];
        fieldsCache.set(typeId, found);
      }
      return found;
    };

    /** Оценки тикета: свои по полям-оценкам; если своих нет — свёрнутые по детям. */
    async function estimatesOf(row: Row & { rollup_estimates: string }): Promise<Estimate[]> {
      const values = json<Record<string, unknown>>(row.field_values, {});
      const own = (Object.keys(values).length ? await fieldsOf(row.type_id) : [])
        .filter((field) => values[field.key] !== undefined && values[field.key] !== null && values[field.key] !== "")
        .map((field) => ({ scaleId: field.scaleId, value: values[field.key] as string | number }));
      if (own.length) return own;
      return Object.values(json<Record<string, ScaledRange>>(row.rollup_estimates, {})).map((range) => ({
        scaleId: range.scaleId,
        value: range.valueId ?? (range.min + range.max) / 2,
      }));
    }

    async function load(spaceId: string) {
      const allScales = (scaleCache ??= await scales.list(SYSTEM_VIEWER));
      let converter = converterCache.get(spaceId);
      if (!converter) {
        converter = await scales.converter(spaceId);
        converterCache.set(spaceId, converter);
      }
      return { allScales, converter };
    }
    return { fieldsOf, estimatesOf, load };
  }

  interface Snapshot {
    catalog: ReturnType<typeof estimateCatalog>;
    rows: Map<string, Row>;
    children: Map<string, (Row & { key: string })[]>;
    caused: Map<string, Set<string>>;
    teams: Set<string>;
    updates: unknown[][];
  }

  async function compute(id: string, actor: HistoryActor, now: number, snapshot: Snapshot): Promise<boolean> {
    const row = snapshot.rows.get(id);
    if (!row) return false;
    const values = json<Record<string, unknown>>(row.field_values, {});
    const common = !values.team && (Boolean(values.coordinator) || snapshot.teams.has(id));
    const settings: RollupSettings = { ...DEFAULT_ROLLUPS, ...json<Partial<RollupSettings>>(row.rollups, {}) };
    if (common) {
      settings.status = true;
      settings.progress = "children";
    }
    // Баги по связи «вызывает» не входят в прогресс и свёртки (R-2.12), даже если их сделали детьми.
    const caused = snapshot.caused.get(id) ?? new Set<string>();
    const children = (snapshot.children.get(id) ?? []).filter((child) => !caused.has(child.id));
    const childEstimates =
      settings.progressByEstimate || settings.estimates ? await mapSeries(children, snapshot.catalog.estimatesOf) : [];
    // No estimate means no conversion, including on an unestimated new child.
    // Still clear any previously rolled-up range when the last estimate disappears.
    const catalog = childEstimates.some((estimates) => estimates.length)
      ? await snapshot.catalog.load(row.space_id)
      : null;
    const days = catalog?.allScales.find((scale) => scale.key === DAYS_SCALE_KEY);
    const weights =
      catalog && settings.progressByEstimate && days
        ? childEstimates.map((estimates) => {
            const range = estimateIn(estimates, days, catalog.allScales, catalog.converter);
            return range ? (range.min + range.max) / 2 : null;
          })
        : [];

    // Пункт-ребёнок чеклиста отмечается сам по статусу ребёнка.
    const checklist = json<ChecklistItem[]>(row.checklist, []);
    const byKey = new Map(children.map((child) => [child.key, child]));
    let checklistChanged = false;
    const synced = checklist.map((item) => {
      const child = item.childKey ? byKey.get(item.childKey) : undefined;
      if (!child) return item;
      const done = child.category === "done";
      if (done !== item.done) checklistChanged = true;
      return { ...item, done };
    });

    const progress = computeProgress(
      settings.progress,
      settings.progressByEstimate,
      row.category,
      synced.map((item) => ({
        done: item.done,
        childId: item.childKey ? (byKey.get(item.childKey)?.id ?? null) : null,
      })),
      children.map((child, index) => ({
        id: child.id,
        category: child.category,
        outcome: child.outcome,
        weight: weights[index] ?? null,
      })),
    );

    const dates = settings.dates
      ? datesRollup(
          children.map((child) => ({
            start: child.rollup_start ?? child.start_date,
            end: child.rollup_end ?? child.end_date,
          })),
        )
      : { start: null, end: null };

    const estimates: Record<string, ScaledRange> = {};
    if (settings.estimates && catalog) {
      for (const field of await snapshot.catalog.fieldsOf(row.type_id)) {
        const target = catalog.allScales.find((scale) => scale.id === field.scaleId);
        if (!target) continue;
        const { result } = rollupEstimates(childEstimates, target, catalog.allScales, catalog.converter);
        if (result) estimates[field.key] = result;
      }
    }

    let statusId = row.status_id;
    let category = row.category;
    let suggestClose = false;
    if (settings.status && children.length) {
      const decision = statusRollup(row.category, children);
      if (decision.action) {
        const target = (await inProgressStatus.get(row.type_id, row.space_id)) as { id: string } | undefined;
        if (target) {
          statusId = target.id;
          category = "in_progress";
        }
      }
      suggestClose = decision.suggestClose && category !== "done";
    }

    const estimatesJson = JSON.stringify(estimates);
    const changed =
      (progress?.done ?? null) !== row.progress_done ||
      (progress?.total ?? null) !== row.progress_total ||
      (progress?.percent ?? null) !== row.progress_percent ||
      dates.start !== row.rollup_start ||
      dates.end !== row.rollup_end ||
      estimatesJson !== row.rollup_estimates ||
      Number(suggestClose) !== row.close_suggested ||
      checklistChanged;
    const statusChanged = statusId !== row.status_id;
    if (!changed && !statusChanged) return false;

    const update = [
      progress?.done ?? null,
      progress?.total ?? null,
      progress?.percent ?? null,
      dates.start,
      dates.end,
      estimatesJson,
      Number(suggestClose),
      JSON.stringify(synced),
      id,
    ];
    snapshot.updates.push(update);
    // Parents must consume the freshly computed child even before the batch is persisted.
    Object.assign(row, {
      progress_done: update[0],
      progress_total: update[1],
      progress_percent: update[2],
      rollup_start: dates.start,
      rollup_end: dates.end,
      rollup_estimates: estimatesJson,
      close_suggested: Number(suggestClose),
      checklist: JSON.stringify(synced),
    });
    if (statusChanged) {
      await db
        .prepare(
          "UPDATE tickets SET status_id = ?, outcome = NULL, status_changed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?",
        )
        .run(statusId, now, now, id);
      const label = async (statusId: string) =>
        ((await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(statusId)) as { name: string }).name;
      await notifyShared(db, id, "shared_status_changed", actor.id, {
        from: await label(row.status_id),
        to: await label(statusId),
      });
      await history.record(
        id,
        actor,
        [
          { field: "status", from: await history.statusValue(row.status_id), to: await history.statusValue(statusId) },
          ...(row.outcome ? [{ field: "outcome", from: { raw: row.outcome, text: row.outcome }, to: null }] : []),
        ],
        now,
      );
      Object.assign(row, { status_id: statusId, category, outcome: null });
    }
    return true;
  }

  return {
    /**
     * Пересчитывает тикеты и всех их предков снизу вверх. Возвращает тикеты, у которых что-то поменялось.
     * Одна транзакция с изменением: свёртка не отстаёт от правды ни на один запрос.
     */
    async recompute(ids: readonly string[], actor: HistoryActor = ROLLUP_ACTOR): Promise<string[]> {
      if (ids.length === 0) return [];
      const affected = [...new Set([...ids, ...(await tree.ancestors(ids))])];
      const order = (await tree.topo(affected)).reverse();
      const now = Date.now();
      const changed: string[] = [];
      // Read one transaction-local snapshot instead of issuing several queries per node.
      // Include direct children outside the affected set: shared branches also contribute.
      const snapshot: Snapshot = {
        catalog: estimateCatalog(),
        rows: new Map(),
        children: new Map(),
        caused: new Map(),
        teams: new Set(),
        updates: [],
      };
      for (let index = 0; index < affected.length; index += 400) {
        const chunk = affected.slice(index, index + 400);
        const edges = (await db
          .prepare(
            `SELECT parent_id, child_id FROM ticket_parents WHERE parent_id IN (${placeholders(chunk)}) ORDER BY position`,
          )
          .all(...chunk)) as { parent_id: string; child_id: string }[];
        // Resolve edges once. An OR with a child subquery made PostgreSQL scan
        // every ticket even when a write affected only a parent and one child.
        const missing = [...new Set([...chunk, ...edges.map((edge) => edge.child_id)])].filter(
          (id) => !snapshot.rows.has(id),
        );
        for (let cursor = 0; cursor < missing.length; cursor += 400) {
          const idsToRead = missing.slice(cursor, cursor + 400);
          const rows = (await db
            .prepare(
              `SELECT t.id, t.key, t.type_id, t.space_id, t.status_id, t.outcome, t.checklist, t.field_values,
             t.start_date, t.end_date, t.rollup_start, t.rollup_end, t.rollup_estimates,
             t.progress_done, t.progress_total, t.progress_percent, t.close_suggested, s.category, ty.rollups,
             CASE WHEN t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id)
               THEN 1 ELSE 0 END AS live
           FROM tickets t
           JOIN scheme_statuses s ON s.id = t.status_id JOIN ticket_types ty ON ty.id = t.type_id
           WHERE t.id IN (${placeholders(idsToRead)})`,
            )
            .all(...idsToRead)) as (Row & { key: string })[];
          for (const row of rows) snapshot.rows.set(row.id, row);
        }
        for (const edge of edges) {
          const child = snapshot.rows.get(edge.child_id) as Row & { key: string };
          if (child) {
            if (child.live && json<Record<string, unknown>>(child.field_values, {}).team)
              snapshot.teams.add(edge.parent_id);
            const children = snapshot.children.get(edge.parent_id) ?? [];
            children.push(child);
            snapshot.children.set(edge.parent_id, children);
          }
        }
        const links = (await db
          .prepare(
            `SELECT l.from_id, l.to_id FROM ticket_links l JOIN link_types t ON t.id = l.type_id
           WHERE t.key = 'causes' AND l.from_id IN (${placeholders(chunk)})`,
          )
          .all(...chunk)) as { from_id: string; to_id: string }[];
        for (const link of links) {
          const caused = snapshot.caused.get(link.from_id) ?? new Set<string>();
          caused.add(link.to_id);
          snapshot.caused.set(link.from_id, caused);
        }
        for (const id of chunk) {
          const row = snapshot.rows.get(id);
          const values = json<Record<string, unknown>>(row?.field_values ?? "{}", {});
          if (Array.isArray(values.involvedTeams) && values.involvedTeams.some((value) => typeof value === "string"))
            snapshot.teams.add(id);
        }
      }
      for (const id of order) if (await compute(id, actor, now, snapshot)) changed.push(id);
      // CASE keeps parameter types inferred from the destination columns on both engines.
      const columns = [
        "progress_done",
        "progress_total",
        "progress_percent",
        "rollup_start",
        "rollup_end",
        "rollup_estimates",
        "close_suggested",
        "checklist",
      ];
      for (let index = 0; index < snapshot.updates.length; index += 50) {
        const chunk = snapshot.updates.slice(index, index + 50);
        const params: unknown[] = [];
        const assignments = columns.map((column, offset) => {
          const cases = chunk.map((update) => {
            params.push(update[8], update[offset]);
            return "WHEN ? THEN ?";
          });
          return `${column} = CASE id ${cases.join(" ")} ELSE ${column} END`;
        });
        params.push(...chunk.map((update) => update[8]));
        await db
          .prepare(`UPDATE tickets SET ${assignments.join(", ")} WHERE id IN (${placeholders(chunk)})`)
          .run(...params);
      }
      return changed;
    },

    /** Пересчитать всё дерево типа (например, после смены настроек свёрток). */
    async recomputeType(typeId: string) {
      const rows = (await db.prepare("SELECT id FROM tickets WHERE type_id = ?").all(typeId)) as { id: string }[];
      return await this.recompute(rows.map((row) => row.id));
    },

    /** Тикеты, у которых есть дети, среди данных (для массового пересчёта). */
    async withChildren(ids: readonly string[]) {
      if (ids.length === 0) return [];
      return (
        (await db
          .prepare(`SELECT DISTINCT parent_id AS id FROM ticket_parents WHERE parent_id IN (${placeholders([...ids])})`)
          .all(...ids)) as { id: string }[]
      ).map((row) => row.id);
    },
  };
}

export type RollupService = ReturnType<typeof rollupService>;
