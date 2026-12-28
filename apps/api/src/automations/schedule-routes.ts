import { registerScheduledEvents } from "./scheduled-events.js";
import type { FastifyInstance } from "fastify";
import type { ScheduledRuleInput } from "@yourtask/contracts";
import { requireAuth } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { scheduledAutomationService } from "./schedules.js";
import { scheduleMaintenance } from "../maintenance.js";
export function registerScheduledAutomations(app: FastifyInstance, db: Database, keyPrefix: string) {
  const service = scheduledAutomationService(db, keyPrefix),
    base = "/api/v1/spaces/:spaceId/scheduled-automations";
  const bodySchema = {
    type: "object",
    additionalProperties: false,
    required: ["name", "enabled", "query", "schedule", "action"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      enabled: { type: "boolean" },
      version: { type: "integer", minimum: 1 },
      query: { type: "string", maxLength: 4000 },
      schedule: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "timezone", "hour", "minute"],
        properties: {
          kind: { type: "string", enum: ["daily", "weekly", "date_field", "event"] },
          event: { type: "string", enum: ["ticket_created", "status_changed"] },
          timezone: { type: "string", minLength: 1, maxLength: 120 },
          hour: { type: "integer", minimum: 0, maximum: 23 },
          minute: { type: "integer", minimum: 0, maximum: 59 },
          weekday: { type: "integer", minimum: 1, maximum: 7 },
          dateField: { type: "string", maxLength: 60 },
          offsetDays: { type: "integer", minimum: -3660, maximum: 3660 },
        },
      },
      action: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["create", "transition"] },
          typeId: { type: "string", maxLength: 100 },
          templateId: { type: "string", maxLength: 100 },
          title: { type: "string", maxLength: 500 },
          statusId: { type: "string", maxLength: 100 },
          outcome: { type: "string", maxLength: 100 },
        },
      },
    },
  };
  app.get<{ Params: { spaceId: string } }>(base, async (request) => ({
    items: await service.list(requireAuth(request).user, request.params.spaceId),
  }));
  app.post<{ Params: { spaceId: string }; Body: ScheduledRuleInput }>(
    base,
    { schema: { body: bodySchema } },
    async (request, reply) =>
      reply.code(201).send(await service.save(requireAuth(request).user, request.params.spaceId, request.body)),
  );
  app.put<{ Params: { spaceId: string; id: string }; Body: ScheduledRuleInput }>(
    `${base}/:id`,
    { schema: { body: bodySchema } },
    async (request) => service.save(requireAuth(request).user, request.params.spaceId, request.body, request.params.id),
  );
  app.post<{ Params: { spaceId: string; id: string }; Body: { ticketKey?: string } | undefined }>(
    `${base}/:id/preview`,
    async (request) =>
      service.preview(
        requireAuth(request).user,
        request.params.spaceId,
        request.params.id,
        Date.now(),
        request.body?.ticketKey,
      ),
  );
  app.post<{ Params: { spaceId: string; id: string } }>(`${base}/:id/run`, async (request) =>
    service.run(requireAuth(request).user, request.params.spaceId, request.params.id),
  );
  app.get<{ Params: { spaceId: string; id: string } }>(`${base}/:id/runs`, async (request) => ({
    items: await service.runs(requireAuth(request).user, request.params.spaceId, request.params.id),
  }));
  const worker = scheduleMaintenance(
    db,
    60000,
    () => service.tick(),
    (error) => app.log.error({ err: error }, "Scheduled automation scan failed"),
  );
  const unregister = registerScheduledEvents(db, (ticketId, event, eventId) => service.event(ticketId, event, eventId));
  app.addHook("onClose", async () => {
    unregister();
    await worker.stop();
  });
}
