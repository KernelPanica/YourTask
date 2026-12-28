import { filterSeries, mapSeries } from "../db/series.js";
import type { MoveInput, StatusCategory, TicketTree, TreeNode, WrapInput } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { forbidden } from "../access/service.js";
import { AppError } from "../errors.js";
import { visibleSql } from "../directory/common.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { placeholders } from "../ticket-types/common.js";
import { progressOf, type TicketRow, type TicketService } from "./service.js";

/**
 * Операции над деревом (R-2.8, R-2.17; YT-09, docs/adr/0015). Каждая операция — одна транзакция:
 * связи, замыкание, видимость ветки, история всех затронутых тикетов и свёртки предков.
 */
export function hierarchyService(db: Database, tickets: TicketService) {
  const { tree, access, rollups, numbering } = tickets;
  const isRoot = async (id: string) => (await tree.parents(id)).length === 0;

  /** Ребёнок, которого зритель может перемещать (право «Перемещать»). */
  async function movable(viewer: UserRow, key: string, ctx: Awaited<ReturnType<typeof access.context>>) {
    const loaded = await tickets.load(viewer, key, ctx);
    tickets.requireRight(loaded.acc, "move");
    return loaded;
  }

  /** Несколько тикетов за раз — массовая операция (R-5.2). */
  function requireBulk(viewer: UserRow, loaded: { acc: { rights: Set<string> } }[]) {
    if (loaded.length > 1 && loaded.some((item) => !item.acc.rights.has("bulk"))) throw forbidden("bulk");
  }

  const service = {
    async addParent(viewer: UserRow, childKey: string, parentKey: string) {
      const ctx = await access.context(viewer);
      const child = await movable(viewer, childKey, ctx);
      const parent = await tickets.load(viewer, parentKey, ctx);
      if ((await tree.parents(child.row.id)).includes(parent.row.id)) return await tickets.get(viewer, child.row.id);
      await db.transaction(async () => {
        const wasRoot = await isRoot(child.row.id);
        await tickets.attach(viewer, parent.row, child.row);
        await numbering.renumber(
          { tickets: [child.row.id], parents: [parent.row.id], spaces: wasRoot ? [child.row.space_id] : [] },
          { kind: "inserted", key: child.row.key },
        );
        await rollups.recompute([parent.row.id, child.row.id]);
      })();
      return await tickets.get(viewer, child.row.id);
    },

    /** Снять связь с одним родителем, не трогая других (R-2.8). */
    async removeParent(viewer: UserRow, childKey: string, parentKey: string) {
      const ctx = await access.context(viewer);
      const child = await movable(viewer, childKey, ctx);
      const parentRow = (await tickets.load(viewer, parentKey, ctx)).row;
      if (!(await tree.parents(child.row.id)).includes(parentRow.id)) {
        throw new AppError(404, "not_found", "This ticket has no such parent");
      }
      await db.transaction(async () => {
        await tickets.detach(viewer, [{ parent: parentRow, child: child.row }]);
        if (await isRoot(child.row.id)) {
          // Стал верхним — в конец ручного порядка пространства.
          await db
            .prepare("UPDATE tickets SET root_position = ? WHERE id = ?")
            .run(await numbering.rootPosition(child.row.space_id), child.row.id);
        }
        await numbering.renumber(
          {
            tickets: [child.row.id],
            parents: [parentRow.id],
            spaces: (await isRoot(child.row.id)) ? [child.row.space_id] : [],
          },
          { kind: "removed", key: child.row.key },
        );
        await rollups.recompute([parentRow.id, child.row.id]);
      })();
      return await tickets.get(viewer, child.row.id);
    },

    /**
     * Массовая смена родителя и перенос ветки: ветка переезжает вместе с корнем одной операцией.
     * fromParentKey — заменить одну связь; без него заменяются все родители.
     */
    async move(viewer: UserRow, input: MoveInput) {
      const ctx = await access.context(viewer);
      const keys = [...new Set(input.keys.map((key) => key.toUpperCase()))];
      const items = await mapSeries(keys, async (key) => await movable(viewer, key, ctx));
      requireBulk(viewer, items);
      const target = input.toParentKey ? (await tickets.load(viewer, input.toParentKey, ctx)).row : null;
      const from = input.fromParentKey ? (await tickets.load(viewer, input.fromParentKey, ctx)).row : null;
      const before = input.beforeKey ? (await tickets.load(viewer, input.beforeKey, ctx)).row : null;
      const moves = await mapSeries(items, async ({ row }) => {
        const current = await tree.parents(row.id);
        const dropIds = (from ? current.filter((id) => id === from.id) : current).filter((id) => id !== target?.id);
        return {
          row,
          current,
          drop: await mapSeries(dropIds, async (id) => (await tickets.load(viewer, id, ctx)).row),
        };
      });
      const touched = new Set<string>();
      const spaces = new Set<string>();
      await db.transaction(async () => {
        let position = target ? await tree.positionBefore(target.id, before?.key) : undefined;
        for (const { row, current, drop } of moves) {
          if (current.length === 0) spaces.add(row.space_id);
          if (drop.length) {
            await tickets.detach(
              viewer,
              drop.map((parent) => ({ parent, child: row })),
            );
            drop.forEach((parent) => touched.add(parent.id));
          }
          if (target) {
            if (current.includes(target.id)) {
              // Тот же родитель — только порядок.
              if (position !== undefined) {
                await db
                  .prepare("UPDATE ticket_parents SET position = ? WHERE parent_id = ? AND child_id = ?")
                  .run(position, target.id, row.id);
              }
            } else {
              await tickets.attach(viewer, target, row, position);
            }
            if (position !== undefined) position += 1e-6;
            touched.add(target.id);
          } else {
            // Без родителя — верхний уровень: ручной порядок в пространстве, beforeKey — перед кем встать.
            await db
              .prepare("UPDATE tickets SET root_position = ? WHERE id = ?")
              .run(await numbering.rootPosition(row.space_id, before?.id ?? null), row.id);
            spaces.add(row.space_id);
          }
          touched.add(row.id);
        }
        // Номера: соседи у старых и новых родителей, верхние тикеты затронутых пространств и ветки перенесённых.
        await numbering.renumber(
          { tickets: items.map(({ row }) => row.id), parents: [...touched], spaces: [...spaces] },
          { kind: "moved", key: (items[0] as { row: TicketRow }).row.key },
        );
        await rollups.recompute([...touched]);
      })();
      return { items: await mapSeries(items, async ({ row }) => await tickets.get(viewer, row.id)) };
    },

    /**
     * «Обернуть в родителя»: новый тикет встаёт между тикетами и их родителем fromParentKey;
     * без него — просто становится родителем выше (в том числе над самым верхним тикетом).
     */
    async wrap(viewer: UserRow, input: WrapInput) {
      const ctx = await access.context(viewer);
      const keys = [...new Set(input.keys.map((key) => key.toUpperCase()))];
      if (keys.length === 0) throw new AppError(400, "validation_failed", "Choose tickets to wrap");
      let items = await mapSeries(keys, async (key) => await movable(viewer, key, ctx));
      requireBulk(viewer, items);
      const from = input.fromParentKey ? (await tickets.load(viewer, input.fromParentKey, ctx)).row : null;
      if (from) {
        // Порядок под новым уровнем — как был у прежнего родителя, а не как отмечали.
        const order = new Map(
          (
            (await db
              .prepare("SELECT child_id AS id, position FROM ticket_parents WHERE parent_id = ?")
              .all(from.id)) as {
              id: string;
              position: number;
            }[]
          ).map((row) => [row.id, row.position]),
        );
        items = [...items].sort((a, b) => (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
        const outside = await filterSeries(items, async ({ row }) => !(await tree.parents(row.id)).includes(from.id));
        if (outside.length) {
          throw new AppError(400, "validation_failed", `Not all tickets are children of ${from.key}`, [
            { field: "keys", message: outside.map(({ row }) => row.key).join(", ") },
          ]);
        }
      }
      const spaceId = input.spaceId ?? from?.space_id ?? (items[0] as { row: TicketRow }).row.space_id;
      await tickets.requireCreate(viewer, spaceId, ctx);
      let id = "";
      await db.transaction(async () => {
        const created = await tickets.insertTicket(
          viewer,
          { spaceId, typeId: input.typeId, title: input.title },
          spaceId,
          tickets.access.creationTeams(ctx, spaceId),
          "wrap",
        );
        id = created.id;
        if (from) {
          const position = (
            (await db
              .prepare("SELECT position FROM ticket_parents WHERE parent_id = ? AND child_id = ?")
              .get(from.id, (items[0] as { row: TicketRow }).row.id)) as { position: number }
          ).position;
          await tickets.detach(
            viewer,
            items.map(({ row }) => ({ parent: from, child: row })),
            "wrap",
          );
          await tickets.attach(viewer, from, created, position, "wrap");
        }
        const roots = (await filterSeries(items, async ({ row }) => await isRoot(row.id))).map(
          ({ row }) => row.space_id,
        );
        for (const { row } of items) await tickets.attach(viewer, created, row, undefined, "wrap");
        await numbering.renumber(
          { tickets: [created.id], parents: from ? [from.id] : [], spaces: [...roots, created.space_id] },
          { kind: "inserted", key: created.key },
        );
        await rollups.recompute([created.id, ...(from ? [from.id] : []), ...items.map(({ row }) => row.id)]);
      })();
      return await tickets.get(viewer, id);
    },

    /**
     * Дерево (R-2.8): пространство или ветка. Общий тикет — под каждым родителем (parentCount > 1).
     * Недоступный узел — без ключа и названия (R-2.17); дети «только заголовка» не показываются (R-2.20).
     */
    async tree(
      viewer: UserRow,
      query: { spaceId?: string; rootKey?: string; only?: ReadonlySet<string> },
    ): Promise<TicketTree> {
      const ctx = await access.context(viewer);
      let roots: string[];
      if (query.rootKey) {
        roots = [(await tickets.load(viewer, query.rootKey, ctx)).row.id];
      } else {
        if (!query.spaceId) throw new AppError(400, "validation_failed", "Choose a space or a root ticket");
        const space = await requireVisibleSpace(db, viewer, query.spaceId);
        roots = (
          (await db
            .prepare(
              `SELECT t.id FROM tickets t WHERE t.space_id = ? AND t.archived_at IS NULL AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
               AND NOT EXISTS (SELECT 1 FROM ticket_parents p JOIN tickets pt ON pt.id = p.parent_id
                 WHERE p.child_id = t.id AND pt.space_id = t.space_id AND pt.archived_at IS NULL)
               ORDER BY t.number LIMIT 2000`,
            )
            .all(space.id)) as { id: string }[]
        ).map((row) => row.id);
      }
      if (query.only && !query.rootKey) {
        roots = [...query.only];
        if (roots.length > 10000)
          throw new AppError(422, "validation_failed", "Tree selection exceeds 10000 nodes; refine the filter");
      }
      const all =
        query.only && !query.rootKey
          ? [...query.only]
          : (await tree.subtree(roots)).filter((id) => !query.only || query.only.has(id)).slice(0, 10000);
      const rows = new Map<string, TicketRow & { status_name: string; category: StatusCategory }>();
      for (let index = 0; index < all.length; index += 500) {
        const chunk = all.slice(index, index + 500);
        for (const row of (await db
          .prepare(
            `SELECT t.*, s.name AS status_name, s.category FROM tickets t JOIN scheme_statuses s ON s.id = t.status_id
             WHERE t.id IN (${placeholders(chunk)}) AND t.archived_at IS NULL`,
          )
          .all(...chunk)) as (TicketRow & { status_name: string; category: StatusCategory; is_test: number })[]) {
          if (row.is_test === 1 && !viewer.isTest) continue;
          rows.set(row.id, row);
        }
      }
      const accs = await access.evaluateMany(viewer, [...rows.keys()], ctx);
      const reach = await tickets.coverage([...rows.keys()]);
      const edges = new Map<string, string[]>();
      const parentCount = new Map<string, number>();
      for (let index = 0; index < all.length; index += 500) {
        const chunk = all.slice(index, index + 500);
        for (const edge of (await db
          .prepare(
            `SELECT parent_id AS p, child_id AS c FROM ticket_parents WHERE parent_id IN (${placeholders(chunk)}) ORDER BY position`,
          )
          .all(...chunk)) as { p: string; c: string }[]) {
          if (!rows.has(edge.c)) continue;
          edges.set(edge.p, [...(edges.get(edge.p) ?? []), edge.c]);
        }
      }
      for (let index = 0; index < all.length; index += 500) {
        const chunk = all.slice(index, index + 500);
        const counts = (await db
          .prepare(
            `SELECT child_id,count(*) AS n FROM ticket_parents WHERE child_id IN (${placeholders(chunk)}) GROUP BY child_id`,
          )
          .all(...chunk)) as { child_id: string; n: number }[];
        for (const row of counts) parentCount.set(row.child_id, Number(row.n));
      }

      // Недоступным — непрозрачные id: по ответу нельзя узнать даже идентификатор тикета.
      const opaque = new Map<string, string>();
      const idOf = (id: string) => {
        const level = accs.get(id)?.level ?? "none";
        if (level !== "none") return id;
        let hidden = opaque.get(id);
        if (!hidden) {
          hidden = `hidden-${opaque.size + 1}`;
          opaque.set(id, hidden);
        }
        return hidden;
      };
      const flow = await tickets.numbering.numbers([...rows.keys()]);
      const numbersOf = (id: string) =>
        (flow.get(id) ?? []).map((entry) => ({
          number: entry.number,
          parentId: entry.parentId && rows.has(entry.parentId) ? idOf(entry.parentId) : null,
        }));
      const nodes: Record<string, TreeNode> = {};
      const children: Record<string, string[]> = {};
      for (const [id, row] of rows) {
        const level = accs.get(id)?.level ?? "none";
        const nodeId = idOf(id);
        const count = parentCount.get(id) ?? 0;
        if (level === "none") {
          nodes[nodeId] = { id: nodeId, available: false, parentCount: count, numbers: numbersOf(id) };
        } else {
          nodes[nodeId] = {
            id: nodeId,
            available: true,
            key: row.key,
            title: row.title,
            typeId: row.type_id,
            spaceId: row.space_id,
            statusName: level === "full" ? row.status_name : "",
            category: level === "full" ? row.category : "queue",
            titleOnly: level === "title",
            progress: progressOf(row),
            coverage: reach.get(id) ?? 0,
            parentCount: count,
            numbers: numbersOf(id),
          };
        }
        if (level !== "title") {
          const list = (edges.get(id) ?? []).map(idOf);
          if (list.length) children[nodeId] = list;
        }
      }
      if (query.only) {
        const nested = new Set([...edges.values()].flat());
        roots = [...rows.keys()].filter((id) => !nested.has(id));
      }
      return { nodes, roots: roots.filter((id) => rows.has(id)).map(idOf), children };
    },
  };
  return service;
}
