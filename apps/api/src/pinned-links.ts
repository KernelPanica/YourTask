import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { accessService } from "./access/service.js";
import { requireAuth, type UserRow } from "./auth/sessions.js";
import { boardService } from "./boards/service.js";
import type { Database } from "./db/index.js";
import { createdAsTest, idParams, nameSchema, visibleSql } from "./directory/common.js";
import { AppError, problemResponses } from "./errors.js";
import { requireVisibleSpace } from "./spaces/routes.js";

interface PinnedLink {
  id: string;
  title: string;
  url: string;
  position: number;
}

interface PinnedLinkRow extends PinnedLink {
  space_id: string | null;
  board_id: string | null;
}

type Scope = { kind: "space" | "board"; id: string };

const pinnedLinkSchema = {
  type: "object",
  required: ["id", "title", "url", "position"],
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    url: { type: "string" },
    position: { type: "integer" },
  },
} as const;

const invalidUrl = () =>
  new AppError(400, "validation_failed", "Use an HTTP(S) URL or an internal path beginning with /", [
    { field: "url", message: "invalid or unsafe URL" },
  ]);

/** Links are navigated by the browser; they are never fetched or previewed by the API. */
function safeUrl(value: string) {
  const text = value.trim();
  // Browsers normalize backslashes and strip some control characters before deciding the origin.
  if (!text || /[\\\u0000-\u0020\u007f]/.test(text)) throw invalidUrl();
  try {
    if (text.startsWith("/")) {
      if (text.startsWith("//")) throw invalidUrl();
      const parsed = new URL(text, "https://yourtask.internal");
      if (parsed.origin !== "https://yourtask.internal") throw invalidUrl();
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    if (!/^https?:\/\//i.test(text)) throw invalidUrl();
    const parsed = new URL(text);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
      throw invalidUrl();
    }
    return parsed.href;
  } catch {
    throw invalidUrl();
  }
}

const toLink = ({ id, title, url, position }: PinnedLink): PinnedLink => ({ id, title, url, position });

/** Pinned navigation links (YT-21): space editors and board owners manage their own scope. */
export const pinnedLinkRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  const access = accessService(db);
  const boards = boardService(db, keyPrefix);
  const tags = ["pinned-links"];

  function requireScope(viewer: UserRow, scope: Scope, edit = false) {
    if (scope.kind === "space") {
      requireVisibleSpace(db, viewer, scope.id);
      if (edit && !access.spaceRights(viewer, scope.id).has("boards_space")) {
        throw new AppError(403, "forbidden", "Changing space links needs the «Configure space boards» right");
      }
    } else {
      const board = boards.get(viewer, scope.id);
      if (edit && !board.canEdit) {
        throw new AppError(403, "forbidden", "Changing board links needs permission to configure the board");
      }
    }
  }

  const scopeColumn = (scope: Scope) => (scope.kind === "space" ? "space_id" : "board_id");

  function list(viewer: UserRow, scope: Scope) {
    requireScope(viewer, scope);
    return (
      db
        .prepare(
          `SELECT id, title, url, position FROM pinned_links
           WHERE ${scopeColumn(scope)} = ? AND ${visibleSql(viewer)} ORDER BY position, id`,
        )
        .all(scope.id) as PinnedLink[]
    ).map(toLink);
  }

  function create(viewer: UserRow, scope: Scope, input: { title: string; url: string }) {
    return db.transaction(() => {
      requireScope(viewer, scope, true);
      const title = input.title.trim();
      if (!title || title.length > 120) {
        throw new AppError(400, "validation_failed", "A link needs a title of 1 to 120 characters", [
          { field: "title", message: "1 to 120 characters required" },
        ]);
      }
      const url = safeUrl(input.url);
      const { position } = db
        .prepare(
          `SELECT coalesce(max(position), -1) + 1 AS position FROM pinned_links
           WHERE ${scopeColumn(scope)} = ? AND ${visibleSql(viewer)}`,
        )
        .get(scope.id) as { position: number };
      const link: PinnedLink = { id: randomUUID(), title, url, position };
      db.prepare(
        `INSERT INTO pinned_links (id, space_id, board_id, title, url, position, created_by, is_test, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        link.id,
        scope.kind === "space" ? scope.id : null,
        scope.kind === "board" ? scope.id : null,
        link.title,
        link.url,
        link.position,
        viewer.id,
        createdAsTest(viewer),
        Date.now(),
      );
      return link;
    })();
  }

  for (const [path, kind] of [
    ["spaces", "space"],
    ["boards", "board"],
  ] as const) {
    app.get(
      `/api/v1/${path}/:id/pinned-links`,
      {
        schema: {
          tags,
          summary: `Pinned navigation links for a visible ${kind}`,
          params: idParams,
          response: {
            200: {
              type: "object",
              required: ["items"],
              properties: { items: { type: "array", items: pinnedLinkSchema } },
            },
            ...problemResponses,
          },
        },
      },
      async (request) => ({
        items: list(requireAuth(request).user, { kind, id: (request.params as { id: string }).id }),
      }),
    );

    app.post(
      `/api/v1/${path}/:id/pinned-links`,
      {
        schema: {
          tags,
          summary: `Pin an HTTP(S) link or internal path to a ${kind}`,
          params: idParams,
          body: {
            type: "object",
            additionalProperties: false,
            required: ["title", "url"],
            properties: { title: nameSchema, url: { type: "string", minLength: 1, maxLength: 2048 } },
          },
          response: { 201: pinnedLinkSchema, ...problemResponses },
        },
      },
      async (request, reply) => {
        const link = create(
          requireAuth(request).user,
          { kind, id: (request.params as { id: string }).id },
          request.body as { title: string; url: string },
        );
        return reply.code(201).send(link);
      },
    );
  }

  app.delete(
    "/api/v1/pinned-links/:id",
    {
      schema: {
        tags,
        summary: "Unpin a navigation link (requires permission to configure its space or board)",
        params: idParams,
        response: { ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireAuth(request);
      const { id } = request.params as { id: string };
      db.transaction(() => {
        const link = db
          .prepare(
            `SELECT id, space_id, board_id, title, url, position FROM pinned_links WHERE id = ? AND ${visibleSql(user)}`,
          )
          .get(id) as PinnedLinkRow | undefined;
        if (!link) throw new AppError(404, "not_found", "Pinned link not found");
        const scope: Scope = link.space_id
          ? { kind: "space", id: link.space_id }
          : { kind: "board", id: link.board_id as string };
        requireScope(user, scope, true);
        db.prepare("DELETE FROM pinned_links WHERE id = ?").run(id);
      })();
      return reply.code(204).send();
    },
  );
};
