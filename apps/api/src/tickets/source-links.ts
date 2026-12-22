import type { FastifyPluginAsync } from "fastify";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { commentService } from "./comments.js";
import { ticketService } from "./service.js";

/** Explicit authenticated attachment: provider events never impersonate a commit author. */
export const sourceLinkRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  const tickets = ticketService(db, keyPrefix);
  const comments = commentService(db, keyPrefix);
  app.post(
    "/api/v1/tickets/:key/source-links",
    {
      schema: {
        tags: ["integrations"],
        summary: "Attach a source reference as a Markdown comment using the caller's ticket permissions",
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string", pattern: "^[A-Za-z]+-[0-9]+$" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["provider", "url"],
          properties: {
            provider: { type: "string", enum: ["gitea", "perforce"] },
            url: { type: "string", maxLength: 2048 },
          },
        },
      },
    },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      const key = (request.params as { key: string }).key;
      const { provider, url } = request.body as { provider: "gitea" | "perforce"; url: string };
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        throw new AppError(400, "validation_failed", "Use an absolute HTTP(S) source URL");
      }
      if (!["https:", "http:"].includes(target.protocol) || target.username || target.password || /[\s<>]/.test(url)) {
        throw new AppError(400, "validation_failed", "Use an absolute HTTP(S) source URL without credentials");
      }
      // Authorization is repeated even for retries, before consulting the deduplication ledger.
      const loaded = await tickets.load(viewer, key);
      tickets.requireRight(loaded.acc, "comment");
      const result = await db.transaction(async () => {
        const existing = (await db
          .prepare("SELECT comment_id FROM ticket_source_links WHERE ticket_id = ? AND provider = ? AND url = ?")
          .get(loaded.row.id, provider, target.href)) as { comment_id: string } | undefined;
        if (existing) return { commentId: existing.comment_id, created: false };
        const label = provider === "gitea" ? "Gitea" : "Perforce";
        const comment = await comments.create(viewer, key, `[${label}](<${target.href}>)`);
        await db
          .prepare("INSERT INTO ticket_source_links (ticket_id, provider, url, comment_id) VALUES (?, ?, ?, ?)")
          .run(loaded.row.id, provider, target.href, comment.id);
        return { commentId: comment.id, created: true };
      })();
      return reply.code(result.created ? 201 : 200).send(result);
    },
  );
};
