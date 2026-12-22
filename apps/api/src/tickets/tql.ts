import { filterSubscriptions, filterSubscriptionRoutes } from "../tql/subscriptions.js";
import type { FastifyPluginAsync } from "fastify";
import { scheduleMaintenance } from "../maintenance.js";
import { type SavedFilterInput } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { problemResponses } from "../errors.js";
import { requireAuth } from "../auth/sessions.js";
import { ticketService } from "./service.js";
import { tqlService } from "./tql-service.js";
export { tqlService, type TqlService } from "./tql-service.js";

// ---- HTTP ----

const filterSchema = {
  type: "object",
  required: ["id", "name", "query", "spaceId", "shared", "owner", "canEdit", "updatedAt"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    query: { type: "string" },
    spaceId: { type: ["string", "null"] },
    shared: { type: "boolean" },
    owner: {
      anyOf: [{ type: "null" }, { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } }],
    },
    canEdit: { type: "boolean" },
    updatedAt: { type: "string" },
    subscribed: { type: "boolean" },
  },
} as const;
const filterBody = {
  type: "object",
  additionalProperties: false,
  required: ["name", "query"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    query: { type: "string", maxLength: 4000 },
    shared: { type: "boolean" },
    spaceId: { type: ["string", "null"], maxLength: 64 },
  },
} as const;

export const tqlRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (app, { db, keyPrefix }) => {
  const service = tqlService(db, ticketService(db, keyPrefix));
  const subscriptions = filterSubscriptions(db, service);
  await app.register(filterSubscriptionRoutes, { subscriptions });
  const scans = scheduleMaintenance(
    db,
    60000,
    () => subscriptions.scan(),
    (error) => app.log.error({ err: error }, "Saved-filter subscription scan failed"),
  );
  app.addHook("onClose", scans.stop);
  const tags = ["search"];

  app.get(
    "/api/v1/search",
    {
      schema: {
        tags,
        summary:
          "TQL or plain words (full text: key, title, description, comments, old number); limited by the viewer's rights",
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", maxLength: 4000 },
            spaceId: { type: "string", maxLength: 64 },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["items", "total", "query", "tree", "tookMs"],
            properties: {
              items: { type: "array", items: { type: "object", additionalProperties: true } },
              total: { type: "integer" },
              query: { type: "string" },
              tree: { type: "object", additionalProperties: true },
              tookMs: { type: "integer" },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) =>
      await service.search(
        requireAuth(request).user,
        request.query as { q: string; spaceId?: string; limit?: number; offset?: number },
      ),
  );

  app.get(
    "/api/v1/search/vocabulary",
    {
      schema: {
        tags,
        summary: "Values for chips and autocomplete: system name and display name of each value",
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => await service.vocabulary(requireAuth(request).user),
  );

  app.get(
    "/api/v1/filters",
    {
      schema: {
        tags,
        summary: "Saved filters: mine and the ones shared in spaces I can see",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { spaceId: { type: "string", maxLength: 64 } },
        },
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: filterSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await service.filters(requireAuth(request).user, (request.query as { spaceId?: string }).spaceId),
    }),
  );

  app.post(
    "/api/v1/filters",
    {
      schema: {
        tags,
        summary: "Save a filter: personal, or shared in a space (needs «Configure space boards»)",
        body: filterBody,
        response: { 201: filterSchema, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply.status(201).send(await service.saveFilter(requireAuth(request).user, request.body as SavedFilterInput)),
  );

  app.put(
    "/api/v1/filters/:id",
    {
      schema: {
        tags,
        summary: "Change a saved filter",
        params: { type: "object", required: ["id"], properties: { id: { type: "string", maxLength: 64 } } },
        body: filterBody,
        response: { 200: filterSchema, ...problemResponses },
      },
    },
    async (request) =>
      await service.saveFilter(
        requireAuth(request).user,
        request.body as SavedFilterInput,
        (request.params as { id: string }).id,
      ),
  );

  app.delete(
    "/api/v1/filters/:id",
    {
      schema: {
        tags,
        summary: "Delete a saved filter",
        params: { type: "object", required: ["id"], properties: { id: { type: "string", maxLength: 64 } } },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await service.deleteFilter(requireAuth(request).user, (request.params as { id: string }).id);
      return reply.status(204).send();
    },
  );
};
