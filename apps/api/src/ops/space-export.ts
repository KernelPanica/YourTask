import { createReadStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { FastifyPluginAsync } from "fastify";
import { forbidden } from "../access/service.js";
import { requireAuth } from "../auth/sessions.js";
import { boardService } from "../boards/service.js";
import type { Database } from "../db/index.js";
import { idParams, visibleSql } from "../directory/common.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { historyService } from "../tickets/history.js";
import { ticketService, type TicketRow } from "../tickets/service.js";

interface ExportOptions {
  db: Database;
  keyPrefix: string;
  attachmentsPath: string;
}

interface ExportFile {
  id: string;
  name: string;
  mime: string;
  sha256: string;
  size: number;
  storage_key: string;
}

export const spaceExportRoutes: FastifyPluginAsync<ExportOptions> = async (app, { db, keyPrefix, attachmentsPath }) => {
  const tickets = ticketService(db, keyPrefix);
  const history = historyService(db);
  const boards = boardService(db, keyPrefix);

  app.get(
    "/api/v1/spaces/:id/export",
    {
      schema: { tags: ["spaces"], summary: "Download a portable space export in NDJSON", params: idParams },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const viewer = auth.user;
      const id = (request.params as { id: string }).id;
      await requireVisibleSpace(db, viewer, id);
      const context = await tickets.access.context(viewer);
      if (!(await tickets.access.spaceRights(viewer, id, context)).has("export")) throw forbidden("export");
      const space = (await db
        .prepare(`SELECT id, slug, name, enforce_subordination AS "enforceSubordination" FROM spaces WHERE id = ?`)
        .get(id)) as { id: string; slug: string; name: string; enforceSubordination: number };
      await tickets.access.log(auth.user, "export.space", { spaceId: id, format: "ndjson" });

      const rows = db.prepare(
        `SELECT * FROM tickets WHERE space_id = ? AND number > ? AND number <= ?
       AND deleted_at IS NULL AND purged_at IS NULL AND ${visibleSql(viewer)} ORDER BY number LIMIT 100`,
      );
      const ceiling = (await db.prepare("SELECT coalesce(max(number),0) AS n FROM tickets").get()) as { n: number };
      const boardIds = (await db
        .prepare(`SELECT id FROM boards WHERE space_id = ? AND ${visibleSql(viewer)} ORDER BY id`)
        .all(id)) as { id: string }[];
      const commentRows = db.prepare(
        `SELECT id, author_id AS "authorId", author_name AS "authorName", body, created_at AS "createdAt", edited_at AS "editedAt"
       FROM ticket_comments WHERE ticket_id = ? AND deleted_at IS NULL AND ${visibleSql(viewer)} ORDER BY created_at, id`,
      );
      const files = db.prepare(
        "SELECT id, name, mime, sha256, size, storage_key FROM attachments WHERE ticket_id = ? ORDER BY id",
      );
      const line = (value: unknown) => JSON.stringify(value) + "\n";
      const slug = space.slug.replace(/[^a-z0-9_-]/gi, "_");
      const rights = await tickets.access.spaceRights(viewer, id, context);
      async function* records() {
        yield line({
          record: "space",
          format: "yourtask-space",
          version: 1,
          exportedAt: new Date().toISOString(),
          space,
        });
        // Board definitions can contain administrator-authored filters. Export them only for space managers.
        if (rights.has("grant"))
          for (const board of boardIds) yield line({ record: "board", board: await boards.get(viewer, board.id) });
        let cursor = 0;
        let count = 0;
        let complete = true;
        for (;;) {
          const page = (await rows.all(id, cursor, ceiling.n)) as TicketRow[];
          if (!page.length) break;
          cursor = page.at(-1)!.number;
          const access = await tickets.access.evaluateMany(
            viewer,
            page.map((row) => row.id),
            context,
          );
          for (const row of page) {
            const allowed = access.get(row.id);
            if (!allowed || allowed.level !== "full" || !allowed.rights.has("export")) continue;
            const ticket = await tickets.hydrate(viewer, row, allowed, context);
            const log = (await history.list(row.id)).filter(
              (entry) =>
                !/^(?:hierarchy|parents?|children|links?|mergedFrom|mergedInto)(?:\.|$)/.test(entry.field) &&
                !(entry.field.startsWith("values.") && ticket.masked.includes(entry.field.slice(7))),
            );
            yield line({ record: "ticket", ticket });
            yield line({ record: "comments", ticketId: row.id, items: await commentRows.all(row.id) });
            yield line({ record: "history", ticketId: row.id, items: log });
            count++;
            for (const { storage_key, ...file } of (await files.all(row.id)) as ExportFile[]) {
              yield line({ record: "attachment", ticketId: row.id, ...file });
              try {
                if (!/^[a-f0-9-]{36}$/.test(storage_key)) throw new Error("Invalid storage key");
                let sequence = 0;
                const path = join(attachmentsPath, "files", storage_key.slice(0, 2), storage_key);
                for await (const bytes of createReadStream(path, { highWaterMark: 64 * 1024 })) {
                  yield line({
                    record: "attachmentChunk",
                    id: file.id,
                    sequence: sequence++,
                    data: (bytes as Buffer).toString("base64"),
                  });
                }
              } catch {
                complete = false;
                yield line({ record: "attachmentError", id: file.id });
              }
            }
          }
        }
        yield line({ record: "end", tickets: count, complete });
      }
      return reply
        .type("application/x-ndjson; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${slug}-yourtask.ndjson"`)
        .send(Readable.from(records()));
    },
  );
};
