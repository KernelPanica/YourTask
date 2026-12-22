import type { Database } from "../db/index.js";
import { placeholders } from "../ticket-types/common.js";
import type { historyService } from "./history.js";
import type { TreeStore } from "./tree.js";
import { applyNumbering } from "./numbering-plan.js";

/**
 * Номер в потоке (R-2.9; YT-11, docs/adr/0017): путь от верхнего предка по порядку детей — 1.3.2.
 * Верхние тикеты нумеруются ручным порядком в своём пространстве. У тикета с несколькими родителями —
 * номер на каждый путь. Ссылки всегда по ключу (R-2.6): номер меняется, ключ — никогда.
 *
 * Пересчёт идёт сверху вниз только по затронутым веткам; изменившиеся номера пишутся в историю
 * системной строкой «номер 1.3 → 1.4, вставлен AOS-…». Уведомлений об этом нет.
 */
export type NumberCause = { kind: "inserted" | "moved" | "removed" | "reordered"; key: string } | null;

export interface FlowNumber {
  number: string;
  parentId: string | null;
}

export function numberingService(db: Database, tree: TreeStore, history: ReturnType<typeof historyService>) {
  const childrenOf = db.prepare(
    "SELECT child_id AS id FROM ticket_parents WHERE parent_id = ? ORDER BY position, created_at, child_id",
  );
  const rootsOf = db.prepare(
    `SELECT t.id FROM tickets t WHERE t.space_id = ? AND t.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM ticket_parents p WHERE p.child_id = t.id)
     ORDER BY t.root_position, t.number`,
  );
  /**
   * Пересчитывает номера: seeds — тикеты, у которых мог поменяться порядок среди соседей
   * (все дети затронутых родителей и верхние тикеты затронутых пространств), и всех их потомков.
   */
  async function renumber(
    seeds: { parents?: readonly string[]; spaces?: readonly string[]; tickets?: readonly string[] },
    cause: NumberCause,
    record = true,
  ) {
    const start = new Set<string>(seeds.tickets ?? []);
    for (const parent of seeds.parents ?? [])
      for (const row of (await childrenOf.all(parent)) as { id: string }[]) start.add(row.id);
    for (const space of seeds.spaces ?? [])
      for (const row of (await rootsOf.all(space)) as { id: string }[]) start.add(row.id);
    if (start.size === 0) return 0;
    const affected = await tree.subtree([...start]);
    const { count, differences } = await applyNumbering(db, affected);
    if (record && cause) {
      // The moved ticket gets its own link event. Only its neighbours and
      // descendants get a separate human-readable number change.
      const value = (rows: { number: string }[]) => {
        const raw = rows.map((row) => row.number);
        return { raw, text: raw.join(", ") };
      };
      await history.recordMany(
        { id: null, name: null, source: "system", detail: `number:${cause.kind}:${cause.key}` },
        differences
          .filter(({ key }) => !cause.key || key !== cause.key)
          .map(({ id, before, after }) => ({
            ticketId: id,
            change: { field: "number", from: value(before), to: value(after) },
          })),
      );
    }
    return count;
  }

  return {
    renumber,

    /** Номера тикетов для показа, по порядку путей. */
    async numbers(ids: readonly string[]): Promise<Map<string, FlowNumber[]>> {
      const map = new Map<string, FlowNumber[]>();
      for (let index = 0; index < ids.length; index += 500) {
        const chunk = ids.slice(index, index + 500);
        if (!chunk.length) continue;
        for (const row of (await db
          .prepare(
            `SELECT ticket_id AS id, number, parent_id FROM ticket_numbers WHERE ticket_id IN (${placeholders(chunk)}) ORDER BY sort_key`,
          )
          .all(...chunk)) as { id: string; number: string; parent_id: string | null }[]) {
          map.set(row.id, [...(map.get(row.id) ?? []), { number: row.number, parentId: row.parent_id }]);
        }
      }
      return map;
    },

    /** Место нового верхнего тикета в пространстве: в конец или перед указанным. */
    async rootPosition(spaceId: string, beforeId?: string | null) {
      // Appending only needs the final root, not every root in the space.
      if (!beforeId) {
        const last = (await db
          .prepare(
            `SELECT t.root_position AS p FROM tickets t
          WHERE t.space_id = ? AND t.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM ticket_parents x WHERE x.child_id = t.id)
          ORDER BY t.root_position DESC, t.number DESC LIMIT 1`,
          )
          .get(spaceId)) as { p: number | null } | undefined;
        return (last?.p ?? 0) + 1;
      }
      const rows = (await db
        .prepare(
          `SELECT t.id, t.root_position AS p FROM tickets t WHERE t.space_id = ? AND t.deleted_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM ticket_parents x WHERE x.child_id = t.id) ORDER BY t.root_position, t.number`,
        )
        .all(spaceId)) as { id: string; p: number | null }[];
      const index = beforeId ? rows.findIndex((row) => row.id === beforeId) : -1;
      if (index < 0) return (rows.at(-1)?.p ?? 0) + 1;
      const previous = index > 0 ? (rows[index - 1]?.p ?? 0) : (rows[0]?.p ?? 1) - 1;
      return (previous + (rows[index]?.p ?? 0)) / 2;
    },

    /** Первое заполнение (после миграции): все пространства без записей в историю. */
    async ensure() {
      const tickets = (
        (await db.prepare("SELECT count(*) AS n FROM tickets WHERE deleted_at IS NULL").get()) as { n: number }
      ).n;
      const numbered = (
        (await db.prepare("SELECT count(DISTINCT ticket_id) AS n FROM ticket_numbers").get()) as { n: number }
      ).n;
      if (tickets === numbered) return;
      await db.transaction(async () => applyNumbering(db))();
    },
  };
}

export type NumberingService = ReturnType<typeof numberingService>;
