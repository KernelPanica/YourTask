import { accessService } from "./access/service.js";
import type { UserRow } from "./auth/sessions.js";
import { boardService } from "./boards/service.js";
import type { Database } from "./db/index.js";
import { AppError } from "./errors.js";

/** Historical values are immutable; current board/ticket ACL is evaluated before every read. */
export async function readSprintReports(db: Database, keyPrefix: string, viewer: UserRow, boardId?: string) {
  const boards = boardService(db, keyPrefix);
  if (boardId) await boards.get(viewer, boardId);
  const rows = (await db
    .prepare(
      `SELECT id,board_id,name,goal,start_date,end_date,started_at,closed_at FROM board_sprints WHERE state='closed' ${boardId ? "AND board_id=?" : ""} ORDER BY closed_at DESC,id`,
    )
    .all(...(boardId ? [boardId] : []))) as {
    id: string;
    board_id: string;
    name: string;
    goal: string;
    start_date: string | null;
    end_date: string | null;
    started_at: number | null;
    closed_at: number | null;
  }[];
  const availableBoards = new Map<string, string | null>();
  const result = [];
  for (const row of rows) {
    if (!availableBoards.has(row.board_id)) {
      try {
        availableBoards.set(row.board_id, (await boards.get(viewer, row.board_id)).name);
      } catch (error) {
        if (error instanceof AppError && [403, 404].includes(error.status)) availableBoards.set(row.board_id, null);
        else throw error;
      }
    }
    const boardName = availableBoards.get(row.board_id);
    if (!boardName) continue;
    const members = (await db
      .prepare(
        "SELECT t.id,c.ticket_key AS key,c.title,c.status_name AS statusName,c.category FROM sprint_closing_tickets c JOIN tickets t ON t.id=c.ticket_id WHERE c.sprint_id=? AND t.deleted_at IS NULL",
      )
      .all(row.id)) as { id: string; key: string; title: string; statusName: string; category: string }[];
    const rights = await accessService(db).evaluateMany(
      viewer,
      members.map((ticket) => ticket.id),
    );
    const visible = members.filter((ticket) => rights.get(ticket.id)?.level === "full");
    const unique = [...new Map(visible.map((ticket) => [ticket.id, ticket])).values()];
    result.push({
      id: row.id,
      boardId: row.board_id,
      boardName,
      name: row.name,
      goal: row.goal,
      startDate: row.start_date,
      endDate: row.end_date,
      startedAt: row.started_at,
      closedAt: row.closed_at,
      state: "closed" as const,
      total: unique.length,
      doneCount: unique.filter((ticket) => ticket.category === "done").length,
      unfinishedCount: unique.filter((ticket) => ticket.category !== "done").length,
      tickets: unique,
    });
  }
  return { contractVersion: 1, items: result };
}
