import { flatMapSeries, mapSeries } from "../db/series.js";
import { rowIdentity } from "../db/product-sql.js";
import { randomUUID } from "node:crypto";
import type { CommentMentions, TicketComment } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { type UserRow } from "../auth/sessions.js";
import { createdAsTest, toPersonRef, type PersonRefRow } from "../directory/common.js";
import { placeholders } from "../ticket-types/common.js";
import { historyService } from "./history.js";
import type { TicketService } from "./service.js";
import { excerptOf, notifier } from "../notifications/service.js";

/**
 * Комментарии к тикету (R-2.25; YT-07, docs/adr/0013): Markdown, упоминания `@логин` и ключей тикетов,
 * правка своих, удаление своих (суперадмин — любых), «Сделать тикетом».
 * Удаление мягкое: в ленте остаётся «комментарий удалён», текст больше не отдаётся.
 */
interface CommentRow {
  id: string;
  ticket_id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  created_ticket_id: string | null;
}

const MENTION_PERSON = /(^|[^\w@.])@([A-Za-z0-9][A-Za-z0-9._-]{1,63})/g;

export function createCommentService(db: Database, tickets: TicketService) {
  const history = historyService(db);
  // Old links remain valid after changing the prefix used for new cards.
  const ticketKey = /\b[A-Z][A-Z0-9]{0,9}-\d+\b/g;

  /** Кого и что упомянули: логины людей из каталога и ключи тикетов. */
  async function extract(body: string) {
    // Одно и то же упоминание может встретиться несколько раз: в запрос — только уникальные.
    const logins = [
      ...new Set(
        [...body.matchAll(MENTION_PERSON)].map((match) => (match[2] ?? "").replace(/[._-]+$/, "").toLowerCase()),
      ),
    ];
    const keys = [...new Set([...body.matchAll(ticketKey)].map((match) => match[0]))];
    const people = logins.length
      ? ((await db
          .prepare(
            `SELECT p.username AS login, u.id, u.name FROM catalog_profiles p JOIN users u ON u.id = p.user_id
             WHERE lower(p.username) IN (${placeholders(logins)})`,
          )
          .all(...logins)) as { login: string; id: string; name: string }[])
      : [];
    const found = keys.length
      ? ((await db.prepare(`SELECT id, key FROM tickets WHERE key IN (${placeholders(keys)})`).all(...keys)) as {
          id: string;
          key: string;
        }[])
      : [];
    return { people, tickets: found };
  }

  async function writeMentions(commentId: string, body: string) {
    const { people, tickets: found } = await extract(body);
    await db.prepare("DELETE FROM comment_mentions WHERE comment_id = ?").run(commentId);
    const insert = db.prepare(
      "INSERT INTO comment_mentions (comment_id, kind, target_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    );
    for (const person of people) await insert.run(commentId, "person", person.id);
    for (const ticket of found) await insert.run(commentId, "ticket", ticket.id);
  }

  /** Упоминания глазами зрителя: недоступные тикеты не раскрываются (R-2.17). */
  async function mentions(viewer: UserRow, body: string): Promise<CommentMentions> {
    const { people, tickets: found } = await extract(body);
    const visible = await flatMapSeries(found, async (item) => {
      try {
        const ticket = await tickets.get(viewer, item.id);
        const status = (await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(ticket.statusId)) as
          | { name: string }
          | undefined;
        return [{ key: ticket.key, title: ticket.title, statusName: status?.name ?? null }];
      } catch {
        return [];
      }
    });
    return { people, tickets: visible };
  }

  async function hydrate(viewer: UserRow, row: CommentRow, canComment: boolean): Promise<TicketComment> {
    const author = row.author_id
      ? ((await db
          .prepare("SELECT id, name, email, deactivated_at IS NOT NULL AS deactivated FROM users WHERE id = ?")
          .get(row.author_id)) as PersonRefRow | undefined)
      : undefined;
    let createdTicket: TicketComment["createdTicket"] = null;
    if (row.created_ticket_id) {
      try {
        const ticket = await tickets.get(viewer, row.created_ticket_id);
        const status = (await db
          .prepare("SELECT name, category FROM scheme_statuses WHERE id = ?")
          .get(ticket.statusId)) as { name: string; category: string } | undefined;
        createdTicket = {
          key: ticket.key,
          title: ticket.title,
          statusName: status?.name ?? null,
          category: status?.category ?? null,
        };
      } catch {
        createdTicket = null;
      }
    }
    const deleted = row.deleted_at !== null;
    const own = row.author_id === viewer.id;
    return {
      id: row.id,
      ticketId: row.ticket_id,
      author: author ? toPersonRef(author) : null,
      authorName: author?.name ?? row.author_name,
      body: deleted ? "" : row.body,
      createdAt: new Date(row.created_at).toISOString(),
      editedAt: row.edited_at === null ? null : new Date(row.edited_at).toISOString(),
      deleted,
      mentions: deleted ? { people: [], tickets: [] } : await mentions(viewer, row.body),
      createdTicket,
      canEdit: !deleted && own && canComment,
      canDelete: !deleted && ((own && canComment) || viewer.role === "superadmin"),
    };
  }

  /** Комментарий, к тикету которого у зрителя есть доступ. */
  async function find(viewer: UserRow, id: string) {
    const row = (await db.prepare("SELECT * FROM ticket_comments WHERE id = ?").get(id)) as CommentRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Comment not found");
    const { acc } = await tickets.load(viewer, row.ticket_id);
    return { row, acc };
  }

  const body = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed)
      throw new AppError(400, "validation_failed", "Write something", [{ field: "body", message: "empty comment" }]);
    return trimmed;
  };

  const service = {
    /** Упоминания в тексте глазами зрителя: описание тикета разбирается так же, как комментарий (R-2.24). */
    mentions,
    async list(viewer: UserRow, key: string) {
      const { row: ticket, acc } = await tickets.load(viewer, key);
      return await mapSeries(
        (await db
          .prepare(`SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at, ${rowIdentity(db)}`)
          .all(ticket.id)) as CommentRow[],
        async (row) => await hydrate(viewer, row, acc.rights.has("comment")),
      );
    },
    async create(viewer: UserRow, key: string, text: string) {
      const loaded = await tickets.load(viewer, key);
      tickets.requireRight(loaded.acc, "comment");
      const ticket = loaded.row;
      const id = randomUUID();
      await db.transaction(async () => {
        await db
          .prepare(
            `INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, body, created_at, is_test)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(id, ticket.id, viewer.id, viewer.name, body(text), Date.now(), createdAsTest(viewer));
        await writeMentions(id, text);
      })();
      // Упомянутым — «упоминание» со ссылкой; наблюдателям — «новый комментарий» (кроме уже упомянутых).
      const mentioned = (await extract(text)).people.map((person) => person.id);
      const watchers = (
        (await db
          .prepare("SELECT user_id FROM ticket_people WHERE ticket_id = ? AND role = 'watcher'")
          .all(ticket.id)) as {
          user_id: string;
        }[]
      ).map((row) => row.user_id);
      const entry = { ticketId: ticket.id, excerpt: excerptOf(text), commentId: id };
      await notifier(db).publish({ kind: "mentioned", actorId: viewer.id, recipients: mentioned, entries: [entry] });
      await notifier(db).publish({
        kind: "commented",
        actorId: viewer.id,
        recipients: watchers.filter((user) => !mentioned.includes(user)),
        entries: [entry],
      });
      const found = await find(viewer, id);
      return await hydrate(viewer, found.row, found.acc.rights.has("comment"));
    },
    async update(viewer: UserRow, id: string, text: string) {
      const { row, acc } = await find(viewer, id);
      if (row.deleted_at !== null) throw new AppError(409, "conflict", "The comment is deleted");
      if (row.author_id !== viewer.id) throw new AppError(403, "forbidden", "You can edit only your own comments");
      tickets.requireRight(acc, "comment");
      await db.transaction(async () => {
        await db
          .prepare("UPDATE ticket_comments SET body = ?, edited_at = ? WHERE id = ?")
          .run(body(text), Date.now(), id);
        await writeMentions(id, text);
      })();
      const found = await find(viewer, id);
      return await hydrate(viewer, found.row, found.acc.rights.has("comment"));
    },
    async remove(viewer: UserRow, id: string) {
      const { row, acc } = await find(viewer, id);
      if (row.deleted_at !== null) return await hydrate(viewer, row, acc.rights.has("comment"));
      if (row.author_id !== viewer.id && viewer.role !== "superadmin") {
        throw new AppError(403, "forbidden", "You can delete only your own comments");
      }
      if (viewer.role !== "superadmin") tickets.requireRight(acc, "comment");
      await db
        .prepare("UPDATE ticket_comments SET deleted_at = ?, deleted_by = ? WHERE id = ?")
        .run(Date.now(), viewer.id, id);
      await db.prepare("DELETE FROM comment_mentions WHERE comment_id = ?").run(id);
      const found = await find(viewer, id);
      return await hydrate(viewer, found.row, found.acc.rights.has("comment"));
    },

    /** «Сделать тикетом»: задача в том же пространстве со ссылкой на комментарий и исполнителем. */
    async makeTicket(
      viewer: UserRow,
      id: string,
      input: { title: string; assigneeId?: string | null; typeId?: string },
    ) {
      const { row } = await find(viewer, id);
      if (row.deleted_at !== null) throw new AppError(409, "conflict", "The comment is deleted");
      if (row.created_ticket_id) throw new AppError(409, "conflict", "A ticket was already made from this comment");
      const source = await tickets.get(viewer, row.ticket_id);
      const typeId =
        input.typeId ??
        ((await db.prepare("SELECT id FROM ticket_types WHERE key = 'task'").get()) as { id: string } | undefined)
          ?.id ??
        source.typeId;
      const quote = row.body
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      let createdKey = "";
      await db.transaction(async () => {
        const created = await tickets.create(
          viewer,
          { spaceId: source.spaceId, typeId, title: input.title },
          `from comment on ${source.key}`,
        );
        createdKey = created.key;
        const description = `Из комментария ${row.author_name} к [${source.key}](/tickets/${source.key}#comment-${row.id}):\n\n${quote}\n`;
        await tickets.update(viewer, created.key, {
          version: created.version,
          description,
          ...(input.assigneeId ? { people: { assigneeIds: [input.assigneeId] } } : {}),
        });
        await db.prepare("UPDATE ticket_comments SET created_ticket_id = ? WHERE id = ?").run(created.id, row.id);
        await history.record(source.id, { id: viewer.id, name: viewer.name, source: "person" }, [
          { field: "comment.ticket", from: null, to: { raw: created.key, text: `${created.key} ${created.title}` } },
        ]);
      })();
      const found = await find(viewer, id);
      return { comment: await hydrate(viewer, found.row, found.acc.rights.has("comment")), ticketKey: createdKey };
    },
  };
  return service;
}
