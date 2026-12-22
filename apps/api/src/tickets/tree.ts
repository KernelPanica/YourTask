import { jsonEach, least } from "../db/product-sql.js";
import type { Database } from "../db/index.js";
import { placeholders } from "../ticket-types/common.js";

/**
 * Дерево тикетов (R-2.8; docs/adr/0015): связи родитель–ребёнок и замыкание «предок–потомок».
 * Замыкание обновляется в той же транзакции, что и связь, поэтому циклы, ветки прав, наследование
 * видимости, охват и свёртки читаются одним запросом без рекурсии.
 */
export function treeStore(db: Database) {
  const store = {
    /** Новый тикет — сам себе предок на глубине 0. */
    async addNode(id: string) {
      await db
        .prepare(
          `INSERT INTO ticket_closure (ancestor_id, descendant_id, depth) VALUES (?, ?, 0) ON CONFLICT DO NOTHING`,
        )
        .run(id, id);
    },

    async parents(id: string): Promise<string[]> {
      return (
        (await db
          .prepare("SELECT parent_id AS id FROM ticket_parents WHERE child_id = ? ORDER BY created_at")
          .all(id)) as {
          id: string;
        }[]
      ).map((row) => row.id);
    },

    async children(id: string): Promise<string[]> {
      return (
        (await db
          .prepare("SELECT child_id AS id FROM ticket_parents WHERE parent_id = ? ORDER BY position")
          .all(id)) as {
          id: string;
        }[]
      ).map((row) => row.id);
    },

    /** Предки (без самого тикета). */
    async ancestors(ids: readonly string[]): Promise<string[]> {
      if (ids.length === 0) return [];
      return (
        (await db
          .prepare(
            `SELECT DISTINCT ancestor_id AS id FROM ticket_closure WHERE descendant_id IN (${placeholders([...ids])}) AND depth > 0`,
          )
          .all(...ids)) as { id: string }[]
      ).map((row) => row.id);
    },

    /** Потомки вместе с самими тикетами. */
    async subtree(ids: readonly string[]): Promise<string[]> {
      if (ids.length === 0) return [];
      const found = new Set(ids);
      for (let index = 0; index < ids.length; index += 400) {
        const chunk = ids.slice(index, index + 400);
        const rows = (await db
          .prepare(
            `SELECT DISTINCT descendant_id AS id FROM ticket_closure WHERE ancestor_id IN (${placeholders(chunk)})`,
          )
          .all(...chunk)) as { id: string }[];
        for (const row of rows) found.add(row.id);
      }
      return [...found];
    },

    /** a — предок b или сам b. */
    async isAncestorOrSelf(a: string, b: string) {
      return (
        a === b ||
        Boolean(await db.prepare("SELECT 1 FROM ticket_closure WHERE ancestor_id = ? AND descendant_id = ?").get(a, b))
      );
    },

    /** Порядок «родители раньше детей» внутри набора (алгоритм Кана по связям внутри набора). */
    async topo(ids: readonly string[]): Promise<string[]> {
      const set = new Set(ids);
      if (set.size <= 1) return [...set];
      const list = [...set];
      const edges: { p: string; c: string }[] = [];
      for (let index = 0; index < list.length; index += 400) {
        const chunk = list.slice(index, index + 400);
        edges.push(
          ...((await db
            .prepare(
              `SELECT parent_id AS p, child_id AS c FROM ticket_parents WHERE child_id IN (${placeholders(chunk)})`,
            )
            .all(...chunk)) as { p: string; c: string }[]),
        );
      }
      const indegree = new Map(list.map((id) => [id, 0]));
      const next = new Map<string, string[]>();
      for (const edge of edges) {
        if (!set.has(edge.p)) continue;
        indegree.set(edge.c, (indegree.get(edge.c) ?? 0) + 1);
        const children = next.get(edge.p) ?? [];
        children.push(edge.c);
        next.set(edge.p, children);
      }
      const queue = list.filter((id) => indegree.get(id) === 0);
      const order: string[] = [];
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor] as string;
        order.push(id);
        for (const child of next.get(id) ?? []) {
          const left = (indegree.get(child) ?? 0) - 1;
          indegree.set(child, left);
          if (left === 0) queue.push(child);
        }
      }
      return order;
    },

    /** Позиция «перед этим ребёнком» у родителя; без ключа или с чужим ключом — undefined (в конец). */
    async positionBefore(parentId: string, beforeKey: string | null | undefined) {
      if (!beforeKey) return undefined;
      const rows = (await db
        .prepare(
          "SELECT t.key, p.position FROM ticket_parents p JOIN tickets t ON t.id = p.child_id WHERE p.parent_id = ? ORDER BY p.position, p.created_at",
        )
        .all(parentId)) as { key: string; position: number }[];
      const index = rows.findIndex((row) => row.key === beforeKey.toUpperCase());
      if (index < 0) return undefined;
      const previous = index > 0 ? (rows[index - 1]?.position ?? 0) : (rows[0]?.position ?? 1) - 1;
      return (previous + (rows[index]?.position ?? 0)) / 2;
    },

    /** Связь parent → child (цикл проверяет вызывающий). position — порядок среди детей. */
    async link(parentId: string, childId: string, userId: string | null, position?: number) {
      const at =
        position ??
        ((
          (await db.prepare("SELECT max(position) AS p FROM ticket_parents WHERE parent_id = ?").get(parentId)) as {
            p: number | null;
          }
        ).p ?? 0) + 1;
      await db
        .prepare(
          `INSERT INTO ticket_parents (parent_id, child_id, position, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(parentId, childId, at, userId, Date.now());
      await db
        .prepare(
          `INSERT INTO ticket_closure (ancestor_id, descendant_id, depth)
         SELECT a.ancestor_id, d.descendant_id, a.depth + d.depth + 1
         FROM ticket_closure a, ticket_closure d WHERE a.descendant_id = ? AND d.ancestor_id = ?
         ON CONFLICT (ancestor_id, descendant_id) DO UPDATE SET depth = ${least(db)}(ticket_closure.depth, excluded.depth)`,
        )
        .run(parentId, childId);
    },

    /** Снимает связи и пересобирает замыкание затронутых веток. */
    async unlink(pairs: readonly { parentId: string; childId: string }[]) {
      if (pairs.length === 0) return;
      const remove = db.prepare("DELETE FROM ticket_parents WHERE parent_id = ? AND child_id = ?");
      for (const pair of pairs) await remove.run(pair.parentId, pair.childId);
      await store.rebuild([...new Set(pairs.map((pair) => pair.childId))]);
    },

    /**
     * Пересобирает «внешних» предков для веток: внутри ветки пути не меняются, поэтому удаляются
     * только пары (внешний предок, узел ветки) и считаются заново сверху вниз.
     */
    async rebuild(rootIds: readonly string[]) {
      const subtree = await store.subtree(rootIds);
      const inside = JSON.stringify(subtree);
      await db
        .prepare(
          `DELETE FROM ticket_closure WHERE descendant_id IN (SELECT value FROM ${jsonEach(db)}(?))
           AND ancestor_id NOT IN (SELECT value FROM ${jsonEach(db)}(?))`,
        )
        .run(inside, inside);
      const parentsOf = db.prepare("SELECT parent_id AS id FROM ticket_parents WHERE child_id = ?");
      const copy = db.prepare(
        `INSERT INTO ticket_closure (ancestor_id, descendant_id, depth)
         SELECT a.ancestor_id, ?, a.depth + 1 FROM ticket_closure a WHERE a.descendant_id = ?
         ON CONFLICT (ancestor_id, descendant_id) DO UPDATE SET depth = ${least(db)}(ticket_closure.depth, excluded.depth)`,
      );
      // Сверху вниз: к моменту узла его родители внутри ветки уже знают своих внешних предков.
      for (const id of await store.topo(subtree)) {
        for (const parent of (await parentsOf.all(id)) as { id: string }[]) await copy.run(id, parent.id);
      }
    },
  };
  return store;
}

export type TreeStore = ReturnType<typeof treeStore>;
