import { requireActiveSpace } from "../spaces/lifecycle-state.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { assertPurpose } from "../attachments/purposes.js";
import { registerWikiLinkTargets } from "./wiki-link-targets.js";
import { requireAdministrator } from "../access/administrator.js";
import { rowIdentity } from "../db/product-sql.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type {
  LinkType,
  LinkTypeInput,
  LinkWarning,
  Ticket,
  TicketLink,
  TicketLinkInput,
  TicketLinkPatch,
  WebLink,
  WebLinkInput,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, type Auth, type SessionStore, type UserRow } from "../auth/sessions.js";
import { forbidden, type ViewerContext } from "../access/service.js";
import { idParams, isUniqueViolation, nameSchema, visibleSql } from "../directory/common.js";
import { systemKey } from "../ticket-types/common.js";
import { fetchTitle } from "../integrations/link-preview.js";
import { resourceFrom, SignInAgainError, type WikiCredential, type YourWiki } from "../integrations/yourwiki.js";
import { ticketService, type TicketRow, type TicketService } from "./service.js";

/**
 * Связи между тикетами и блок ссылок (R-2.13, R-2.17, R-2.24, R-2.40; YT-12, docs/adr/0018).
 * Связь хранится один раз и видна с обеих сторон; смена типа — одно действие; удаление связи тикеты не трогает.
 */
interface BulkEpicLinks {
  keys: string[];
  epicKey: string;
  typeId: string;
  action: "add" | "remove";
}
interface LinkRow {
  id: string;
  type_id: string;
  from_id: string;
  to_id: string;
}

interface TypeRow {
  id: string;
  key: string;
  name: string;
  inverse_name: string;
  symmetric: number;
  is_system: number;
  links: number;
}

const toType = (row: TypeRow): LinkType => ({
  id: row.id,
  key: row.key,
  name: row.name,
  inverseName: row.inverse_name,
  symmetric: row.symmetric === 1,
  system: row.is_system === 1,
  links: row.links,
});

export function linkService(db: Database, tickets: TicketService) {
  const { history, access } = tickets;

  async function types(viewer: UserRow, where = "1 = 1", ...params: unknown[]): Promise<LinkType[]> {
    return (
      (await db
        .prepare(
          `SELECT t.*, (SELECT count(*) FROM ticket_links l WHERE l.type_id = t.id) AS links FROM link_types t
           WHERE ${viewer.isTest ? "1 = 1" : "t.is_test = 0"} AND ${where}
           ORDER BY t.is_system DESC, t.created_at,
             CASE t.key WHEN 'relates' THEN 1 WHEN 'blocks' THEN 2 WHEN 'duplicates' THEN 3
                        WHEN 'clones' THEN 4 WHEN 'causes' THEN 5 ELSE 6 END, ${rowIdentity(db, "t.")}`,
        )
        .all(...params)) as TypeRow[]
    ).map(toType);
  }

  async function type(viewer: UserRow, id: string) {
    const found = (await types(viewer, "t.id = ?", id))[0];
    if (!found)
      throw new AppError(400, "validation_failed", "Unknown link type", [{ field: "typeId", message: "not found" }]);
    return found;
  }

  const label = (linkType: LinkType, direction: "out" | "in") =>
    direction === "out" || linkType.symmetric ? linkType.name : linkType.inverseName;

  const forTicket = async (viewer: UserRow, ticketId: string, ctx: ViewerContext): Promise<TicketLink[]> =>
    await tickets.linksFor(viewer, ticketId, ctx);

  const text = (linkType: LinkType, direction: "out" | "in", other: Pick<TicketRow, "id" | "key" | "title">) => ({
    raw: other.id,
    text: `${label(linkType, direction)}: ${other.key} ${other.title}`,
  });

  /** Запись о связи в журнал обеих сторон. */
  async function record(
    viewer: UserRow,
    linkType: LinkType,
    from: TicketRow,
    to: TicketRow,
    change: "add" | "remove",
    previous?: LinkType,
  ) {
    const now = Date.now();
    const actor = tickets.actorOf(viewer);
    const sides: [TicketRow, TicketRow, "out" | "in"][] = [
      [from, to, "out"],
      [to, from, "in"],
    ];
    for (const [self, other, direction] of sides) {
      const value = text(linkType, direction, other);
      await history.record(
        self.id,
        actor,
        [
          change === "add"
            ? { field: "links", from: previous ? text(previous, direction, other) : null, to: value }
            : { field: "links", from: value, to: null },
        ],
        now,
      );
    }
  }

  /** Связь, которую зритель может менять: правка хотя бы одной стороны и обе стороны видны целиком. */
  async function editable(viewer: UserRow, id: string, ctx: ViewerContext) {
    const row = (await db.prepare("SELECT * FROM ticket_links WHERE id = ?").get(id)) as LinkRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Link not found");
    const from = await tickets.load(viewer, row.from_id, ctx);
    const to = await tickets.load(viewer, row.to_id, ctx);
    if (!from.acc.rights.has("edit") && !to.acc.rights.has("edit")) throw forbidden("edit");
    return { row, from: from.row, to: to.row };
  }

  async function lockDependencyGraph() {
    if ("dialect" in db && db.dialect === "postgres")
      await db.prepare("SELECT id FROM link_types WHERE key='blocks' ORDER BY id FOR UPDATE").all();
  }

  async function requireAcyclic(linkType: LinkType, fromId: string, toId: string, excludedId = "") {
    if (linkType.key !== "blocks") return;
    // Serialize graph updates across PostgreSQL processes before reading reachability.
    // SQLite's write transaction already serializes the same read/check/write sequence.
    await lockDependencyGraph();
    const cycle = await db
      .prepare(
        `WITH RECURSIVE reachable(id) AS (
      SELECT ? UNION SELECT l.to_id FROM ticket_links l JOIN reachable r ON l.from_id=r.id
      WHERE l.type_id=? AND l.id<>?
    ) SELECT 1 FROM reachable WHERE id=? LIMIT 1`,
      )
      .get(toId, linkType.id, excludedId, fromId);
    if (cycle)
      throw new AppError(422, "validation_failed", "This dependency would create a cycle", [
        { field: "targetKey", message: "dependency_cycle" },
      ]);
  }

  return {
    types,
    forTicket,

    async createType(viewer: UserRow, input: LinkTypeInput) {
      const id = randomUUID();
      const key = systemKey(input.name, input.key, "link");
      const symmetric = Boolean(input.symmetric);
      try {
        await db
          .prepare(
            `INSERT INTO link_types (id, key, name, inverse_name, "symmetric", is_system, is_test, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          )
          .run(
            id,
            key,
            input.name.trim(),
            symmetric ? input.name.trim() : input.inverseName?.trim() || input.name.trim(),
            Number(symmetric),
            viewer.isTest ? 1 : 0,
            Date.now(),
            Date.now(),
          );
      } catch (error) {
        if (isUniqueViolation(error)) throw new AppError(409, "conflict", `Link type key "${key}" is already used`);
        throw error;
      }
      return await type(viewer, id);
    },

    async updateType(viewer: UserRow, id: string, input: Partial<LinkTypeInput>) {
      const current = await type(viewer, id);
      await db
        .prepare("UPDATE link_types SET name = ?, inverse_name = ?, updated_at = ? WHERE id = ?")
        .run(
          input.name?.trim() ?? current.name,
          current.symmetric ? (input.name?.trim() ?? current.name) : (input.inverseName?.trim() ?? current.inverseName),
          Date.now(),
          id,
        );
      return await type(viewer, id);
    },

    async deleteType(viewer: UserRow, id: string) {
      const current = await type(viewer, id);
      if (current.system) throw new AppError(409, "conflict", "Link types of R-2.13 cannot be deleted");
      if (current.links) throw new AppError(409, "conflict", `The type is used by ${current.links} link(s)`);
      await db.prepare("DELETE FROM link_types WHERE id = ?").run(id);
    },

    /** Добавить связь со стороны тикета key; direction in — цель «откуда», этот тикет «куда». */
    /** Explicit membership links only. The hierarchy, owners and workflow do not move. */
    async setEpicLinks(viewer: UserRow, input: BulkEpicLinks) {
      return db
        .transaction(async () => {
          const ctx = await access.context(viewer);
          const keys = [...new Set(input.keys.map((k) => k.trim().toUpperCase()))];
          const epic = (await tickets.load(viewer, input.epicKey.trim(), ctx)).row;
          if (
            epic.key !== input.epicKey.trim().toUpperCase() ||
            !(await db.prepare("SELECT 1 FROM ticket_types WHERE id=? AND key='epic'").get(epic.type_id))
          )
            throw new AppError(400, "validation_failed", "Choose the current key of an Epic", [
              { field: "epicKey", message: "expected_epic" },
            ]);
          if (keys.includes(epic.key) || keys.length !== input.keys.length)
            throw new AppError(400, "validation_failed", "Choose distinct tickets other than the Epic");
          const linkType = await type(viewer, input.typeId);
          const rows = (await db
            .prepare(
              `SELECT t.* FROM tickets t WHERE t.key IN (${keys.map(() => "?").join(",")}) AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")} ORDER BY t.id`,
            )
            .all(...keys)) as TicketRow[];
          const allowed = await tickets.access.evaluateMany(
            viewer,
            rows.map((r) => r.id),
            ctx,
          );
          if (rows.length !== keys.length || rows.some((r) => allowed.get(r.id)?.level !== "full"))
            throw new AppError(404, "not_found", "Some tickets are no longer available");
          for (const row of rows) {
            const acc = allowed.get(row.id)!;
            tickets.requireRight(acc, "bulk");
            tickets.requireRight(acc, "edit");
          }
          await tickets.lockVersions(viewer, [epic, ...rows]);
          const found = (await db
            .prepare("SELECT id,from_id,to_id,type_id FROM ticket_links WHERE type_id=? AND (to_id=? OR from_id=?)")
            .all(linkType.id, epic.id, epic.id)) as LinkRow[];
          const matches = new Map<string, LinkRow>();
          for (const link of found) {
            if (link.to_id === epic.id) matches.set(link.from_id, link);
            else if (linkType.symmetric) matches.set(link.to_id, link);
          }
          const changed: string[] = [];
          const refresh = new Set<string>();
          for (const row of rows) {
            const existing = matches.get(row.id);
            // A retry after a lost response must not record a duplicate change.
            if (input.action === "add") {
              if (existing) continue;
              await requireAcyclic(linkType, row.id, epic.id);
              await db
                .prepare(
                  "INSERT INTO ticket_links (id,type_id,from_id,to_id,created_by,created_at) VALUES (?,?,?,?,?,?)",
                )
                .run(randomUUID(), linkType.id, row.id, epic.id, viewer.id, Date.now());
              await record(viewer, linkType, row, epic, "add");
              refresh.add(row.id);
            } else {
              if (!existing) continue;
              if (linkType.key === "blocks") await lockDependencyGraph();
              const [from, to] = existing.from_id === row.id ? [row, epic] : [epic, row];
              await db.prepare("DELETE FROM ticket_links WHERE id=?").run(existing.id);
              await record(viewer, linkType, from!, to!, "remove");
              refresh.add(from!.id);
            }
            changed.push(row.key);
          }
          if (changed.length) {
            await tickets.rollups.recompute([...refresh]);
            await access.log(viewer, "links.bulk", {
              typeId: linkType.id,
              targetId: epic.id,
              action: input.action,
              count: changed.length,
            });
          }
          return { changed, unchanged: keys.length - changed.length };
        })
        .immediate();
    },

    async add(viewer: UserRow, key: string, input: TicketLinkInput): Promise<Ticket> {
      const ctx = await access.context(viewer);
      const self = await tickets.load(viewer, key, ctx);
      const target = await tickets.load(viewer, input.targetKey, ctx);
      tickets.requireRight(self.acc, "edit");
      if (target.row.id === self.row.id) {
        throw new AppError(400, "validation_failed", "A ticket cannot be linked to itself", [
          { field: "targetKey", message: "the same ticket" },
        ]);
      }
      const linkType = await type(viewer, input.typeId);
      const [from, to] = input.direction === "in" ? [target.row, self.row] : [self.row, target.row];
      const exists = await db
        .prepare(
          `SELECT 1 FROM ticket_links WHERE type_id = ? AND ((from_id = ? AND to_id = ?) ${linkType.symmetric ? "OR (from_id = ? AND to_id = ?)" : ""})`,
        )
        .get(linkType.id, from.id, to.id, ...(linkType.symmetric ? [to.id, from.id] : []));
      if (exists) throw new AppError(409, "link_exists", "These tickets are already linked this way");
      await db.transaction(async () => {
        await tickets.lockVersions(viewer, [from, to]);
        await requireAcyclic(linkType, from.id, to.id);
        await db
          .prepare(
            "INSERT INTO ticket_links (id, type_id, from_id, to_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(randomUUID(), linkType.id, from.id, to.id, viewer.id, Date.now());
        await record(viewer, linkType, from, to, "add");
        // Баг по связи «вызывает» не входит в прогресс (R-2.12): свёртка стороны «откуда» пересчитывается.
        await tickets.rollups.recompute([from.id]);
      })();
      return await tickets.get(viewer, self.row.id);
    },

    /** Смена типа одним действием (R-2.13); direction — со стороны fromKey. */
    async change(viewer: UserRow, id: string, input: TicketLinkPatch): Promise<Ticket> {
      const ctx = await access.context(viewer);
      const { row, from, to } = await editable(viewer, id, ctx);
      const previous = await type(viewer, row.type_id);
      const next = await type(viewer, input.typeId);
      const self = (await tickets.load(viewer, input.fromKey, ctx)).row;
      if (self.id !== from.id && self.id !== to.id)
        throw new AppError(400, "validation_failed", "fromKey is not a side of the link");
      const other = self.id === from.id ? to : from;
      const direction = input.direction ?? (self.id === from.id ? "out" : "in");
      const [newFrom, newTo] = direction === "out" ? [self, other] : [other, self];
      await db.transaction(async () => {
        await tickets.lockVersions(viewer, [from, to]);
        if (previous.key === "blocks") await lockDependencyGraph();
        await requireAcyclic(next, newFrom.id, newTo.id, id);
        try {
          await db
            .prepare("UPDATE ticket_links SET type_id = ?, from_id = ?, to_id = ? WHERE id = ?")
            .run(next.id, newFrom.id, newTo.id, id);
        } catch (error) {
          if (isUniqueViolation(error))
            throw new AppError(409, "link_exists", "These tickets are already linked this way");
          throw error;
        }
        await record(viewer, next, newFrom, newTo, "add", previous);
        await tickets.rollups.recompute([from.id, to.id]);
      })();
      return await tickets.get(viewer, self.id);
    },

    /** Удаление связи тикеты не трогает. */
    async remove(viewer: UserRow, id: string, fromKey: string): Promise<Ticket> {
      const ctx = await access.context(viewer);
      const { row, from, to } = await editable(viewer, id, ctx);
      const linkType = await type(viewer, row.type_id);
      await db.transaction(async () => {
        await tickets.lockVersions(viewer, [from, to]);
        if (linkType.key === "blocks") await lockDependencyGraph();
        await db.prepare("DELETE FROM ticket_links WHERE id = ?").run(id);
        await record(viewer, linkType, from, to, "remove");
        await tickets.rollups.recompute([from.id]);
      })();
      return await tickets.get(viewer, fromKey);
    },
  };
}

export type LinkService = ReturnType<typeof linkService>;

// ---- блок ссылок ----

interface WebRow {
  id: string;
  ticket_id: string;
  kind: "web" | "yourwiki";
  url: string;
  document_id: string | null;
  purpose: string | null;
  title: string | null;
  created_at: number;
}

export function webLinkService(db: Database, tickets: TicketService, wiki: YourWiki | null, allowPrivate: boolean) {
  /** Документ глазами зрителя — WK-02 от его имени. Ошибки не роняют карточку: ссылка помечается. */
  async function documentFor(row: WebRow, who: WikiCredential) {
    if (!wiki) return { error: "wiki_down" as const };
    if (!who.token) return { error: "sign_in_again" as const };
    try {
      if (row.document_id && resourceFrom(wiki.baseUrl, row.url)?.kind === "folder") {
        if (!wiki.folder) return { error: "wiki_down" as const };
        return { doc: await wiki.folder(row.document_id, who) };
      }
      return { doc: row.document_id ? await wiki.document(row.document_id, who) : await wiki.resolve(row.url, who) };
    } catch (error) {
      return { error: error instanceof SignInAgainError ? ("sign_in_again" as const) : ("wiki_down" as const) };
    }
  }

  async function insert(
    viewer: UserRow,
    ticket: TicketRow,
    url: URL,
    isWiki: boolean,
    documentId: string | null,
    title: string | null,
    purpose?: string,
  ) {
    const position =
      ((
        (await db.prepare("SELECT max(position) AS p FROM ticket_web_links WHERE ticket_id = ?").get(ticket.id)) as {
          p: number | null;
        }
      ).p ?? 0) + 1;
    await db.transaction(async () => {
      const current = await tickets.load(viewer, ticket.id);
      tickets.requireRight(current.acc, "edit");
      await assertPurpose(db, tickets, current.row.type_id, current.acc, purpose);
      await db
        .prepare(
          `INSERT INTO ticket_web_links (id, ticket_id, kind, url, document_id, title, title_fetched_at, position, created_by, created_at, purpose)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          ticket.id,
          isWiki ? "yourwiki" : "web",
          url.href,
          documentId,
          title,
          Date.now(),
          position,
          viewer.id,
          Date.now(),
          purpose ?? null,
        );
      await tickets.history.record(ticket.id, tickets.actorOf(viewer), [
        {
          field: "webLinks",
          from: null,
          to: isWiki ? { raw: "YourWiki", text: "YourWiki" } : { raw: url.href, text: title ?? url.href },
        },
      ]);
    })();
  }

  async function list(viewer: UserRow, who: WikiCredential, key: string): Promise<WebLink[]> {
    const ticket = await tickets.get(viewer, key);
    const rows = (await db
      .prepare("SELECT * FROM ticket_web_links WHERE ticket_id = ? ORDER BY position")
      .all(ticket.id)) as WebRow[];
    const hidden = ticket.visibility.effective !== "open";
    return await Promise.all(
      rows
        .filter((row) => !row.purpose || !ticket.masked.includes(row.purpose))
        .map(async (row): Promise<WebLink> => {
          const base = {
            id: row.id,
            purpose: row.purpose,
            kind: row.kind,
            url: row.url,
            createdAt: new Date(row.created_at).toISOString(),
          };
          if (row.kind === "web") return { ...base, title: row.title, document: null, warning: null };
          const result = await documentFor(row, who);
          if ("error" in result)
            return { ...base, url: "", title: null, document: null, warning: null, unavailable: result.error };
          const doc = result.doc;
          const readable =
            doc.state === "available" &&
            doc.access !== "none" &&
            doc.id &&
            wiki &&
            (!row.document_id || doc.id === row.document_id) &&
            /^[A-Za-z0-9_-]{1,128}$/.test(doc.id);
          const wikiUrl =
            readable && wiki && doc.id
              ? `${wiki.baseUrl.replace(/\/+$/, "")}/${doc.kind === "folder" ? "folders" : "documents"}/${encodeURIComponent(doc.id)}`
              : null;
          // Расхождение доступов (R-2.24): считаем, только если YourWiki сообщает, кому открыт документ.
          const warning: LinkWarning | null =
            doc.state !== "available" || !doc.audience
              ? null
              : hidden && doc.audience === "everyone"
                ? "ticket_hidden_document_open"
                : !hidden && doc.audience === "restricted"
                  ? "ticket_open_document_restricted"
                  : null;
          return {
            ...base,
            // Название — только живое и только если YourWiki его показал этому человеку.
            url: wikiUrl ?? "",
            title: doc.state === "unavailable" ? null : doc.title,
            document: {
              ...(wikiUrl && doc.kind ? { kind: doc.kind, path: doc.path ?? [] } : {}),
              state: doc.state,
              access: doc.access,
              source: doc.source,
              wikiUrl,
              originalUrl: wikiUrl && doc.original.available && doc.original.url ? doc.original.url : null,
              canRequestAccess: false,
              requested: false,
            },
            warning,
          };
        }),
    );
  }

  return {
    list,
    /** Caller validates the document outside its transaction; insertion reuses normal web-link audit. */
    async addValidatedWiki(viewer: UserRow, ticket: TicketRow, document: { id: string; url: string }) {
      await insert(viewer, ticket, new URL(document.url), true, document.id, null);
    },

    async add(viewer: UserRow, who: WikiCredential, key: string, input: WebLinkInput) {
      const { row: ticket, acc } = await tickets.load(viewer, key);
      tickets.requireRight(acc, "edit");
      let url: URL;
      try {
        url = new URL(input.url.trim());
      } catch {
        throw new AppError(400, "validation_failed", "Paste a full address starting with http:// or https://", [
          { field: "url", message: "not a URL" },
        ]);
      }
      if (url.username || url.password || (url.protocol !== "http:" && url.protocol !== "https:")) {
        throw new AppError(400, "validation_failed", "Only http and https links", [
          { field: "url", message: "unsupported scheme" },
        ]);
      }
      const isWiki = Boolean(wiki?.owns(url.href));
      const match = isWiki && wiki ? resourceFrom(wiki.baseUrl, url.href) : null;
      const documentId = match?.id ?? null;
      if (match?.kind === "folder" && input.purpose)
        throw new AppError(400, "validation_failed", "This field requires a document, not a folder");
      if (match) url = new URL(match.url);
      // У документа YourWiki название не храним: его показывают живым и только тем, кому YourWiki его открыл.
      const title = isWiki ? null : input.title?.trim() || (await fetchTitle(url.href, allowPrivate));
      if (wiki && isWiki && documentId) {
        const access = await documentFor(
          {
            id: "",
            ticket_id: ticket.id,
            kind: "yourwiki",
            url: url.href,
            document_id: documentId,
            title: null,
            created_at: 0,
            purpose: input.purpose ?? null,
          },
          who,
        );
        if ("error" in access)
          throw new AppError(
            access.error === "sign_in_again" ? 409 : 502,
            access.error === "sign_in_again" ? "conflict" : "integration_unavailable",
            "Cannot confirm Wiki access",
          );
        if (access.doc.id !== documentId || access.doc.state !== "available" || access.doc.access === "none")
          throw new AppError(404, "not_found", "Document unavailable");
      }
      await insert(viewer, ticket, url, isWiki, documentId, title, input.purpose);
      return list(viewer, who, ticket.key);
    },

    async remove(viewer: UserRow, who: WikiCredential, id: string) {
      const ticketKey = await db.transaction(async () => {
        const row = (await db.prepare("SELECT * FROM ticket_web_links WHERE id = ?").get(id)) as WebRow | undefined;
        if (!row) throw new AppError(404, "not_found", "Link not found");
        // Guard the actual owning space before following a retained ticket redirect.
        // The row lock serializes this mutation with lifecycle deletion on PostgreSQL.
        const owner = (await db
          .prepare(
            `SELECT t.space_id FROM tickets t JOIN spaces s ON s.id=t.space_id WHERE t.id=?${isPostgresDatabase(db) ? " FOR SHARE OF s" : ""}`,
          )
          .get(row.ticket_id)) as { space_id: string } | undefined;
        if (!owner) throw new AppError(404, "not_found", "Link not found");
        await requireActiveSpace(db, owner.space_id);
        const { row: ticket, acc } = await tickets.load(viewer, row.ticket_id);
        tickets.requireRight(acc, "edit");
        if (row.purpose && (await tickets.access.maskedFields(acc.profiles)).has(row.purpose)) throw forbidden("edit");
        await db.prepare("DELETE FROM ticket_web_links WHERE id = ?").run(id);
        await tickets.history.record(ticket.id, tickets.actorOf(viewer), [
          {
            field: "webLinks",
            from:
              row.kind === "web" ? { raw: row.url, text: row.title ?? row.url } : { raw: "YourWiki", text: "YourWiki" },
            to: null,
          },
        ]);
        return ticket.key;
      })();
      return list(viewer, who, ticketKey);
    },
  };
}

export type WebLinkService = ReturnType<typeof webLinkService>;

// ---- маршруты ----

const typeSchema = {
  type: "object",
  required: ["id", "key", "name", "inverseName", "symmetric", "system", "links"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    inverseName: { type: "string" },
    symmetric: { type: "boolean" },
    system: { type: "boolean" },
    links: { type: "integer" },
  },
} as const;
const loose = { type: "object", additionalProperties: true } as const;
const keyParams = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", maxLength: 64 } },
} as const;
const webList = {
  200: { type: "object", required: ["items"], properties: { items: { type: "array", items: loose } } },
  ...problemResponses,
};

export const linkRoutes: FastifyPluginAsync<{
  db: Database;
  keyPrefix: string;
  wiki: YourWiki | null;
  linkPreviewPrivate: boolean;
  sessions: SessionStore;
}> = async (app, { db, keyPrefix, wiki, linkPreviewPrivate, sessions }) => {
  const who = (auth: Auth): WikiCredential => ({
    token: sessions.yourspaceToken(auth.session),
    subject: auth.user.yourspaceSubject ?? null,
  });
  const tickets = ticketService(db, keyPrefix);
  const links = linkService(db, tickets);
  const web = webLinkService(db, tickets, wiki, linkPreviewPrivate);
  await registerWikiLinkTargets(app, { db, tickets, web, wiki, who });
  const tags = ["links"];

  app.get(
    "/api/v1/link-types",
    {
      schema: {
        tags,
        summary: "Link types of R-2.13 and the ones an admin added",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: typeSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({ items: await links.types(requireAuth(request).user) }),
  );

  app.post<{ Body: BulkEpicLinks }>(
    "/api/v1/tickets/bulk-epic-links",
    {
      schema: {
        tags,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys", "epicKey", "typeId", "action"],
          properties: {
            keys: {
              type: "array",
              minItems: 1,
              maxItems: 500,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 128 },
            },
            epicKey: { type: "string", minLength: 1, maxLength: 128 },
            typeId: { type: "string", minLength: 1, maxLength: 128 },
            action: { enum: ["add", "remove"] },
          },
        },
      },
    },
    async (request) => links.setEpicLinks(requireAuth(request).user, request.body),
  );

  const typeBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      name: nameSchema,
      inverseName: nameSchema,
      symmetric: { type: "boolean" },
      key: { type: "string", maxLength: 60 },
    },
  } as const;

  app.post(
    "/api/v1/link-types",
    {
      schema: {
        tags,
        summary: "Add a link type (application administrator)",
        body: { ...typeBody, required: ["name"] },
        response: { 201: typeSchema, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(await links.createType((await requireAdministrator(request, db)).user, request.body as LinkTypeInput)),
  );

  app.patch(
    "/api/v1/link-types/:id",
    {
      schema: {
        tags,
        summary: "Rename a link type (application administrator)",
        params: idParams,
        body: { ...typeBody, minProperties: 1 },
        response: { 200: typeSchema, ...problemResponses },
      },
    },
    async (request) =>
      await links.updateType(
        (await requireAdministrator(request, db)).user,
        (request.params as { id: string }).id,
        request.body as Partial<LinkTypeInput>,
      ),
  );

  app.delete(
    "/api/v1/link-types/:id",
    {
      schema: {
        tags,
        summary: "Delete an unused custom link type (application administrator)",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await links.deleteType((await requireAdministrator(request, db)).user, (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/v1/tickets/:key/links",
    {
      schema: {
        tags,
        summary:
          "Link two tickets (any spaces). direction in: the target is the «from» side. A duplicate gives link_exists",
        params: keyParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["typeId", "targetKey"],
          properties: {
            typeId: { type: "string", maxLength: 64 },
            targetKey: { type: "string", maxLength: 40 },
            direction: { type: "string", enum: ["out", "in"] },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) =>
      await links.add(
        requireAuth(request).user,
        (request.params as { key: string }).key,
        request.body as TicketLinkInput,
      ),
  );

  app.patch(
    "/api/v1/links/:id",
    {
      schema: {
        tags,
        summary: "Change the link type in one action (e.g. blocks → relates to); the tickets stay",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["typeId", "fromKey"],
          properties: {
            typeId: { type: "string", maxLength: 64 },
            fromKey: { type: "string", maxLength: 40 },
            direction: { type: "string", enum: ["out", "in"] },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) =>
      await links.change(
        requireAuth(request).user,
        (request.params as { id: string }).id,
        request.body as TicketLinkPatch,
      ),
  );

  app.delete(
    "/api/v1/links/:id",
    {
      schema: {
        tags,
        summary: "Remove a link; the tickets stay",
        params: idParams,
        querystring: {
          type: "object",
          required: ["fromKey"],
          properties: { fromKey: { type: "string", maxLength: 40 } },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) =>
      await links.remove(
        requireAuth(request).user,
        (request.params as { id: string }).id,
        (request.query as { fromKey: string }).fromKey,
      ),
  );

  app.get(
    "/api/v1/tickets/:key/web-links",
    {
      schema: {
        tags,
        summary:
          "Links block: web pages with titles and YourWiki documents with a live title, access and state for the viewer",
        params: keyParams,
        response: webList,
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      return { items: await web.list(auth.user, who(auth), (request.params as { key: string }).key) };
    },
  );

  app.post(
    "/api/v1/tickets/:key/web-links",
    {
      schema: {
        tags,
        summary: "Add a link: any http(s) address (the page title is fetched) or a YourWiki document address",
        params: keyParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["url"],
          properties: {
            url: { type: "string", minLength: 1, maxLength: 2000 },
            title: { type: "string", maxLength: 300 },
            purpose: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
        response: webList,
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      return {
        items: await web.add(
          auth.user,
          who(auth),
          (request.params as { key: string }).key,
          request.body as WebLinkInput,
        ),
      };
    },
  );

  app.delete(
    "/api/v1/web-links/:id",
    { schema: { tags, summary: "Remove a link from the block", params: idParams, response: webList } },
    async (request) => {
      const auth = requireAuth(request);
      return { items: await web.remove(auth.user, who(auth), (request.params as { id: string }).id) };
    },
  );
};
