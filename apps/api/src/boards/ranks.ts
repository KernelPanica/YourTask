import type { BoardOrderInput } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { forEachSeries } from "../db/series.js";
import { AppError } from "../errors.js";

import type { TicketService } from "../tickets/service.js";
import type { TqlService } from "../tickets/tql-service.js";
import { both, CARD_LIMIT, type BoardRow } from "./model.js";

/** Board membership, stable rank writes and stale drag-anchor validation. Callers own transactions. */
export function boardRanks(db: Database, tickets: Pick<TicketService, "requireRight">, tql: TqlService) {
  /** Order keys must be visible members of this board, not arbitrary tickets. */
  async function orderMembers(
    viewer: UserRow,
    row: BoardRow,
    keys: readonly string[],
    requireMove: boolean,
    expected?: BoardOrderInput["expected"],
  ) {
    const normalized = keys.map((key) => key.toUpperCase());
    if (normalized.length > CARD_LIMIT || new Set(normalized).size !== normalized.length) {
      throw new AppError(400, "validation_failed", "The card order contains duplicate or too many tickets");
    }
    if (
      expected &&
      (expected.length !== normalized.length ||
        new Set(expected.map((item) => item.key.toUpperCase())).size !== normalized.length)
    ) {
      throw new AppError(400, "validation_failed", "The order and its snapshot must contain the same cards");
    }
    if (!normalized.length) return [];
    const base = await tql.parse(row.query);
    const { ids, accs } = await tql.match(
      viewer,
      {
        where: both(base.where, {
          kind: "cond",
          field: "key",
          op: "in",
          values: normalized.map((text) => ({ kind: "word", text })),
        }),
        orderBy: [],
      },
      {},
    );
    const members = (await db
      .prepare(
        `SELECT t.id, t.key, t.version, t.archived_at FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value`,
      )
      .all(JSON.stringify(ids))) as { id: string; key: string; version: number; archived_at: number | null }[];
    const byKey = new Map(
      members.filter((item) => accs.get(item.id)?.level === "full").map((item) => [item.key, item]),
    );
    const ordered = normalized.map((key) => {
      const item = byKey.get(key);
      if (!item)
        throw new AppError(
          422,
          "validation_failed",
          "A ticket is unavailable or no longer matches this board. Refresh the board and try again.",
        );
      if (requireMove) {
        tickets.requireRight(accs.get(item.id)!, "status");
        if (item.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      }
      return item.id;
    });
    if (expected) {
      const previous = expected.map(({ key, version }) => {
        const item = byKey.get(key.toUpperCase());
        if (!item || item.version !== version)
          throw new AppError(409, "conflict", "This board has changed. Refresh and try again.");
        return item.id;
      });
      await checkAnchorOrder(row.id, previous);
    }
    return ordered;
  }

  async function writeRanks(boardId: string, order: readonly string[]) {
    if (!order.length) return;
    const existing = (await db
      .prepare(`SELECT ticket_id, rank FROM board_ranks WHERE board_id = ? ORDER BY rank, ticket_id`)
      .all(boardId)) as { ticket_id: string; rank: number }[];
    const ranked = existing.map((item) => item.ticket_id);
    const known = new Set(ranked);
    for (const id of order) if (!known.has(id)) ranked.push(id);
    const selected = new Set(order);
    let next = 0;
    // Only replace the submitted cards' slots: filtered-out cards retain their relative positions.
    const merged = ranked.map((id) => (selected.has(id) ? order[next++]! : id));
    const upsert = db.prepare(
      `INSERT INTO board_ranks (board_id, ticket_id, rank) VALUES (?, ?, ?)
       ON CONFLICT (board_id, ticket_id) DO UPDATE SET rank = excluded.rank`,
    );
    await forEachSeries(merged, async (id, index) => {
      const rank = (index + 1) * 1024;
      if (existing[index]?.ticket_id !== id || existing[index]?.rank !== rank) await upsert.run(boardId, id, rank);
    });
  }

  async function checkAnchorOrder(boardId: string, order: readonly string[], movedId?: string) {
    const anchors = order.filter((id) => id !== movedId);
    if (anchors.length < 2) return;
    const ranked = (await db
      .prepare(
        `SELECT t.id FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value
         LEFT JOIN board_ranks r ON r.ticket_id = t.id AND r.board_id = ?
         ORDER BY r.rank ASC NULLS LAST,
           COALESCE(${jsonExtract(db)}(t.field_values, '$.due_date'), t.end_date, '9999'), t.number`,
      )
      .all(JSON.stringify(anchors), boardId)) as { id: string }[];
    if (ranked.some(({ id }, index) => id !== anchors[index])) {
      throw new AppError(409, "conflict", "The card order changed. Refresh the board and try again.");
    }
  }

  return { orderMembers, writeRanks, checkAnchorOrder };
}
