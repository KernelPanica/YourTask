import type { Database } from "../db/index.js";
import { placeholders } from "../ticket-types/common.js";

type NumberRow = { number: string; parent_id: string | null; sort_key: string };

type Root = { id: string; space_id: string };
type Edge = { parent_id: string; child_id: string };
type Change = { id: string; key: string | undefined; before: NumberRow[]; after: NumberRow[] };

/** A full rebuild and a local reorder use the same path ordering and batch writer.
 * Only the selection differs. Outside parents supply their existing number(s). */
export async function applyNumbering(db: Database, affected?: readonly string[]) {
  // Read every sibling to get the true position, but recalculate only the selected subtree.
  const inside = new Set(affected);
  const keys = new Map<string, string>();
  const rootSpaces = new Set<string>();
  const parentIds = new Set<string>();

  async function read<T>(sql: (condition: string) => string, field: string, ids?: readonly string[]): Promise<T[]> {
    if (!ids) return (await db.prepare(sql("1=1")).all()) as T[];
    const rows: T[] = [];
    for (let index = 0; index < ids.length; index += 400) {
      const chunk = ids.slice(index, index + 400);
      rows.push(...((await db.prepare(sql(field + " IN (" + placeholders(chunk) + ")")).all(...chunk)) as T[]));
    }
    return rows;
  }

  if (affected) {
    const rows = await read<Root & { key: string; parent_id: string | null }>(
      (where) =>
        "SELECT t.id,t.key,t.space_id,p.parent_id FROM tickets t LEFT JOIN ticket_parents p ON p.child_id=t.id WHERE " +
        where,
      "t.id",
      affected,
    );
    for (const row of rows) {
      keys.set(row.id, row.key);
      if (row.parent_id === null) rootSpaces.add(row.space_id);
      else parentIds.add(row.parent_id);
    }
  }
  const roots = await read<Root>(
    (where) => `SELECT t.id, t.space_id FROM tickets t
    WHERE ${where} AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_parents p WHERE p.child_id = t.id)
    ORDER BY t.space_id, t.root_position, t.number`,
    "t.space_id",
    affected ? [...rootSpaces] : undefined,
  );
  const edges = await read<Edge>(
    (where) => `SELECT parent_id, child_id FROM ticket_parents WHERE ${where}
    ORDER BY parent_id, position, created_at, child_id`,
    "parent_id",
    affected ? [...parentIds] : undefined,
  );
  const children = new Map<string, string[]>();
  const parents = new Map<string, { id: string; rank: number }[]>();
  for (const edge of edges) {
    const siblings = children.get(edge.parent_id) ?? [];
    siblings.push(edge.child_id);
    children.set(edge.parent_id, siblings);
    const incoming = parents.get(edge.child_id) ?? [];
    incoming.push({ id: edge.parent_id, rank: siblings.length });
    parents.set(edge.child_id, incoming);
  }
  const ids = affected ? [...inside] : roots.map((row) => row.id);
  if (!affected) for (const id of ids) inside.add(id);
  if (!affected)
    for (let cursor = 0; cursor < ids.length; cursor++) {
      for (const child of children.get(ids[cursor]!) ?? []) {
        if (!inside.has(child)) {
          inside.add(child);
          ids.push(child);
        }
      }
    }
  const before = new Map<string, NumberRow[]>();
  for (const row of await read<NumberRow & { ticket_id: string }>(
    (where) =>
      "SELECT ticket_id, number, parent_id, sort_key FROM ticket_numbers WHERE " + where + " ORDER BY sort_key",
    "ticket_id",
    affected ? [...new Set([...inside, ...parentIds])] : undefined,
  )) {
    const rows = before.get(row.ticket_id) ?? [];
    rows.push(row);
    before.set(row.ticket_id, rows);
  }
  const remaining = new Map(ids.map((id) => [id, (parents.get(id) ?? []).filter((p) => inside.has(p.id)).length]));
  const queue = ids.filter((id) => remaining.get(id) === 0);
  const result = new Map<string, NumberRow[]>();
  const ranks = new Map<string, number>();
  const pad = (n: number) => String(n).padStart(5, "0");
  for (const root of roots) {
    const rank = (ranks.get(root.space_id) ?? 0) + 1;
    ranks.set(root.space_id, rank);
    if (!inside.has(root.id)) continue;
    result.set(root.id, [{ number: String(rank), parent_id: null, sort_key: pad(rank) }]);
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor]!;
    if (parents.has(id)) {
      const rows: NumberRow[] = [];
      for (const parent of parents.get(id)!) {
        for (const base of (inside.has(parent.id) ? result.get(parent.id) : before.get(parent.id)) ?? []) {
          rows.push({
            number: `${base.number}.${parent.rank}`,
            parent_id: parent.id,
            sort_key: `${base.sort_key}.${pad(parent.rank)}`,
          });
        }
      }
      rows.sort((a, b) => a.sort_key.localeCompare(b.sort_key));
      result.set(id, rows);
    }
    for (const child of children.get(id) ?? []) {
      if (!inside.has(child)) continue;
      const left = remaining.get(child)! - 1;
      remaining.set(child, left);
      if (left === 0) queue.push(child);
    }
  }
  if (queue.length !== ids.length) throw new Error("Cannot number a cyclic ticket hierarchy");
  const changed: string[] = [];
  const differences: Change[] = [];
  const inserts: (NumberRow & { ticket_id: string })[] = [];
  for (const [id, rows] of result) {
    const old = before.get(id) ?? [];
    if (
      old.length === rows.length &&
      old.every((row, i) => row.number === rows[i]?.number && row.parent_id === rows[i]?.parent_id)
    )
      continue;
    changed.push(id);
    if (affected && old.length) differences.push({ id, key: keys.get(id), before: old, after: rows });
    for (const row of rows) inserts.push({ ...row, ticket_id: id });
  }
  for (let index = 0; index < changed.length; index += 400) {
    const chunk = changed.slice(index, index + 400);
    await db.prepare(`DELETE FROM ticket_numbers WHERE ticket_id IN (${placeholders(chunk)})`).run(...chunk);
  }
  for (let index = 0; index < inserts.length; index += 200) {
    const chunk = inserts.slice(index, index + 200);
    await db
      .prepare(
        `INSERT INTO ticket_numbers (ticket_id, number, parent_id, sort_key) VALUES ${chunk.map(() => "(?, ?, ?, ?)").join(", ")} ON CONFLICT DO NOTHING`,
      )
      .run(...chunk.flatMap((row) => [row.ticket_id, row.number, row.parent_id, row.sort_key]));
  }
  return { count: changed.length, differences };
}
