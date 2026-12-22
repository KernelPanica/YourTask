import type { FastifyPluginAsync } from "fastify";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { problemResponses } from "../errors.js";
import { tagService } from "./service.js";

export const tagRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const service = tagService(db);
  app.get(
    "/api/v1/tags",
    {
      schema: {
        tags: ["tickets"],
        summary: "Global tag suggestions",
        querystring: { type: "object", properties: { q: { type: "string", maxLength: 60 } } },
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => await service.list(requireAuth(request).user, (request.query as { q?: string }).q),
  );
  app.post(
    "/api/v1/tags/replace",
    {
      schema: {
        tags: ["tickets"],
        summary: "Rename a global tag or merge it into another tag",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["from", "to"],
          properties: {
            from: { type: "string", minLength: 1, maxLength: 60 },
            to: { type: "string", minLength: 1, maxLength: 60 },
          },
        },
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => {
      const { from, to } = request.body as { from: string; to: string };
      return await service.replace(requireAuth(request).user, from, to);
    },
  );
};
