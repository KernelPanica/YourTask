import type { FastifyInstance } from "fastify";
import { requireAuth, type Auth } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { jsonEach } from "../db/product-sql.js";
import { visibleSql } from "../directory/common.js";
import { AppError, problemResponses } from "../errors.js";
import {
  resourceFrom,
  SignInAgainError,
  WikiSecondFactorError,
  type WikiCredential,
  type YourWiki,
} from "../integrations/yourwiki.js";
import type { TicketRow, TicketService } from "./service.js";
import type { WebLinkService } from "./links.js";

type Document = { id: string; title: string; url: string };
export async function registerWikiLinkTargets(
  app: FastifyInstance,
  options: {
    db: Database;
    tickets: TicketService;
    web: WebLinkService;
    wiki: YourWiki | null;
    who: (auth: Auth) => WikiCredential;
  },
) {
  const { db, tickets, web, wiki, who } = options;
  async function source(url: string, auth: Auth): Promise<Document> {
    if (!wiki) throw new AppError(502, "integration_unavailable", "YourWiki is not connected");
    const match = resourceFrom(wiki.baseUrl, url);
    if (!match || url !== match.url || !wiki.owns(url))
      throw new AppError(400, "validation_failed", "Choose a canonical YourWiki document URL");
    const { id, kind } = match;
    const credential = who(auth);
    if (!credential.token) throw new AppError(409, "conflict", "Sign in again to authorize YourWiki");
    let doc;
    try {
      doc = kind === "folder" ? await wiki.folder?.(id, credential) : await wiki.document(id, credential);
    } catch (error) {
      if (error instanceof SignInAgainError) throw new AppError(409, "conflict", "Sign in again to authorize YourWiki");
      throw new AppError(502, "integration_unavailable", "YourWiki is unavailable");
    }
    if (
      !doc ||
      (doc.kind ?? "document") !== kind ||
      doc.id !== id ||
      doc.state !== "available" ||
      (doc.access !== "read" && doc.access !== "write") ||
      !doc.title
    ) {
      throw new AppError(404, "not_found", "The YourWiki document is unavailable");
    }
    return { id, title: doc.title, url };
  }
  async function linked(ids: string[], document: Document) {
    const rows = (await db
      .prepare(
        `SELECT DISTINCT w.ticket_id FROM ${jsonEach(db)}(?) j JOIN ticket_web_links w ON w.ticket_id = j.value
      WHERE w.kind = 'yourwiki' AND (w.document_id = ? OR w.url = ?)`,
      )
      .all(JSON.stringify(ids), document.id, document.url)) as { ticket_id: string }[];
    return new Set(rows.map((row) => row.ticket_id));
  }
  app.get<{ Params: { key: string }; Querystring: { q: string; after?: string; resources?: string; parent?: string } }>(
    "/api/v1/tickets/:key/wiki-documents",
    {
      schema: {
        tags: ["links"],
        summary: "Find a Wiki document for this ticket with your own Wiki access",
        params: { type: "object", properties: { key: { type: "string", maxLength: 64 } } },
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", maxLength: 200 },
            resources: { type: "string", enum: ["1"] },
            parent: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" },
            after: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" },
          },
        },
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const auth = requireAuth(request);
      const { acc } = await tickets.load(auth.user, request.params.key);
      tickets.requireRight(acc, "edit");
      if (!wiki?.search) throw new AppError(502, "integration_unavailable", "YourWiki is not connected");
      const q = request.query.q.trim();
      const createUrl = new URL(wiki.baseUrl.replace(/\/+$/, "") + "/?create=document").href;
      const resources = request.query.resources === "1";
      if (!q && !resources) return { items: [], nextCursor: null, createUrl };
      try {
        const results = await wiki.search(q, who(auth), request.query.after, {
          resources,
          ...(resources && !q && request.query.parent ? { parent: request.query.parent } : {}),
        });
        return { ...results, createUrl };
      } catch (error) {
        if (error instanceof WikiSecondFactorError)
          throw new AppError(403, "forbidden", "YourWiki requires a second factor in YourSpace", [
            { field: "wiki.mfa", message: "Confirm sign-in with a second factor in YourSpace" },
          ]);
        if (error instanceof SignInAgainError)
          throw new AppError(409, "conflict", "Sign in again to authorize YourWiki");
        throw new AppError(502, "integration_unavailable", "Wiki search is unavailable");
      }
    },
  );
  const urlSchema = { type: "string", minLength: 1, maxLength: 2048 } as const;
  const loose = { type: "object", additionalProperties: true } as const;
  app.get<{ Querystring: { url: string; q?: string; view?: string } }>(
    "/api/v1/wiki-link-targets",
    {
      schema: {
        tags: ["links"],
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["url"],
          properties: {
            url: urlSchema,
            view: { type: "string", enum: ["linked"] },
            q: { type: "string", maxLength: 500 },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const auth = requireAuth(request);
      const document = await source(request.query.url, auth);
      const q = request.query.q?.trim() ?? "";
      const ctx = await tickets.access.context(auth.user);
      if (request.query.view === "linked") {
        // Resolve both sides for this viewer on every visit. Never send a Task
        // directory or an aggregate count of inaccessible tickets to Wiki.
        const items: { key: string; title: string; space: string }[] = [];
        const rows = (await db
          .prepare(
            `SELECT t.id,t.key,t.title,s.slug,w.purpose
          FROM ticket_web_links w JOIN tickets t ON t.id=w.ticket_id JOIN spaces s ON s.id=t.space_id
          WHERE w.kind='yourwiki' AND (w.document_id=? OR w.url=?)
            AND t.deleted_at IS NULL AND ${visibleSql(auth.user, "t.is_test")}
            AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id=t.id)
          ORDER BY t.number DESC,t.id`,
          )
          .all(document.id, document.url)) as {
          id: string;
          key: string;
          title: string;
          slug: string;
          purpose: string | null;
        }[];
        const ids = [...new Set(rows.map((row) => row.id))];
        const shown = new Set<string>();
        const allowed = await tickets.access.evaluateMany(auth.user, ids, ctx);
        for (const row of rows) {
          const access = allowed.get(row.id);
          if (!access || access.level !== "full" || shown.has(row.id)) continue;
          if (row.purpose && (await tickets.access.maskedFields(access.profiles)).has(row.purpose)) continue;
          items.push({ key: row.key, title: row.title, space: row.slug });
          shown.add(row.id);
        }
        return { document, items, canLink: ctx.superadmin || ctx.grants.some((grant) => grant.rights.edit?.length) };
      }
      // A reader cannot acquire edit rights through ticket scope or visibility.
      if (!ctx.superadmin && !ctx.grants.some((grant) => grant.rights.edit?.length)) {
        return { document, items: [] };
      }
      type Candidate = Pick<TicketRow, "id" | "key" | "title" | "type_id" | "number">;
      const selected: Candidate[] = [];
      let cursor: Candidate | undefined;
      while (selected.length < 20) {
        const batch = (await db
          .prepare(
            `SELECT t.id, t.key, t.title, t.type_id, t.number FROM tickets t
          WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND ${visibleSql(auth.user, "t.is_test")}
          AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id)
          AND (? = '' OR lower(t.key) = lower(?) OR tql_contains(t.title, ?))
          ${cursor ? "AND (t.number < ? OR (t.number = ? AND t.id < ?))" : ""}
          ORDER BY t.number DESC, t.id DESC LIMIT 100`,
          )
          .all(q, q, q, ...(cursor ? [cursor.number, cursor.number, cursor.id] : []))) as Candidate[];
        if (!batch.length) break;
        const access = await tickets.access.evaluateMany(
          auth.user,
          batch.map((row) => row.id),
          ctx,
        );
        selected.push(
          ...batch
            .filter((row) => access.get(row.id)?.level === "full" && access.get(row.id)?.rights.has("edit"))
            .slice(0, 20 - selected.length),
        );
        cursor = batch[batch.length - 1];
        if (batch.length < 100) break;
      }
      const existing = await linked(
        selected.map((row) => row.id),
        document,
      );
      return {
        document,
        items: selected.map((row) => ({
          key: row.key,
          title: row.title,
          typeId: row.type_id,
          linked: existing.has(row.id),
        })),
      };
    },
  );
  app.post<{ Body: { url: string; keys: string[] } }>(
    "/api/v1/wiki-link-targets",
    {
      schema: {
        tags: ["links"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["url", "keys"],
          properties: {
            url: urlSchema,
            keys: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 64 },
            },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const document = await source(request.body.url, auth);
      return db.transaction(async () => {
        const ctx = await tickets.access.context(auth.user);
        const targets: TicketRow[] = [];
        for (const key of request.body.keys) {
          const { row, acc } = await tickets.load(auth.user, key, ctx);
          tickets.requireRight(acc, "edit");
          if (acc.level !== "full" || row.deleted_at !== null)
            throw new AppError(403, "forbidden", "Ticket cannot be edited");
          targets.push(row);
        }
        // Serialize repeated saves for these tickets; SQLite serializes its write transactions.
        if (isPostgresDatabase(db)) {
          await db
            .prepare(
              `SELECT id FROM tickets WHERE id IN (SELECT value FROM ${jsonEach(db)}(?))
            ORDER BY id FOR UPDATE`,
            )
            .all(JSON.stringify(targets.map((row) => row.id)));
        }
        const existing = await linked(
          targets.map((row) => row.id),
          document,
        );
        for (const ticket of targets)
          if (!existing.has(ticket.id)) {
            await web.addValidatedWiki(auth.user, ticket, document);
            existing.add(ticket.id);
          }
        return { keys: targets.map((row) => row.key) };
      })();
    },
  );
}
