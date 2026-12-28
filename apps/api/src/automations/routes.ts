import { registerScheduledAutomations } from "./schedule-routes.js";
import type { FastifyPluginAsync } from "fastify";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { automationService, type RuleInput } from "./service.js";

const action = {
  type: "object",
  additionalProperties: false,
  required: ["kind"],
  properties: {
    kind: { type: "string", enum: ["comment", "assign", "priority", "add_tag", "remove_tag", "unassign", "watch"] },
    body: { type: "string", minLength: 1, maxLength: 50000 },
    assigneeId: { type: "string", minLength: 1, maxLength: 120 },
    priority: { type: "string", enum: ["highest", "high", "normal", "low", "lowest"] },
    tag: { type: "string", minLength: 1, maxLength: 120 },
    userId: { type: "string", minLength: 1, maxLength: 120 },
  },
} as const;
const input = {
  type: "object",
  additionalProperties: false,
  required: ["name", "enabled", "event", "conditions", "action"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    enabled: { type: "boolean" },
    event: { type: "string", enum: ["ticket_created", "status_changed"] },
    conditions: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...Object.fromEntries(
          ["typeId", "statusId", "priority", "tag"].map((key) => [
            key,
            { type: "string", minLength: 1, maxLength: 120 },
          ]),
        ),
        match: { type: "string", enum: ["all", "any", "none"] },
        unassigned: { type: "boolean" },
      },
    },
    action,
    additionalActions: { type: "array", maxItems: 7, items: action },
  },
} as const;
export const automationRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  registerScheduledAutomations(app, db, keyPrefix);
  const service = automationService(db);
  const base = "/api/v1/spaces/:spaceId/automations";
  app.get(base, async (request) => ({
    items: await service.list(requireAuth(request).user, (request.params as { spaceId: string }).spaceId),
  }));
  app.post(base, { schema: { body: input } }, async (request, reply) => {
    const rule = await service.save(
      requireAuth(request).user,
      (request.params as { spaceId: string }).spaceId,
      request.body as RuleInput,
    );
    return reply.code(201).send(rule);
  });
  app.put(`${base}/:id`, { schema: { body: input } }, async (request) => {
    const { spaceId, id } = request.params as { spaceId: string; id: string };
    return await service.save(requireAuth(request).user, spaceId, request.body as RuleInput, id);
  });
  app.get(`${base}/:id/runs`, async (request) => {
    const { spaceId, id } = request.params as { spaceId: string; id: string };
    return { items: await service.runs(requireAuth(request).user, spaceId, id) };
  });
};
