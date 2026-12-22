import type { FastifyPluginAsync } from "fastify";
import { requireSuperadmin } from "../auth/sessions.js";
import { problemResponses } from "../errors.js";
import type { backupService, BackupSettings } from "./service.js";

type Service = Awaited<ReturnType<typeof backupService>>;
export const backupRoutes: FastifyPluginAsync<{ service: Service }> = async (app, { service }) => {
  app.get(
    "/api/v1/admin/backup",
    { schema: { tags: ["admin"], summary: "Backup settings and latest execution", response: { ...problemResponses } } },
    async (request) => {
      requireSuperadmin(request);
      return await service.state();
    },
  );
  app.patch(
    "/api/v1/admin/backup",
    {
      schema: {
        tags: ["admin"],
        summary: "Configure daily encrypted backups",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            hourUtc: { type: "integer", minimum: 0, maximum: 23 },
            retentionDays: { type: "integer", minimum: 1, maximum: 365 },
          },
        },
        response: { ...problemResponses },
      },
    },
    async (request) => {
      const auth = requireSuperadmin(request);
      return await service.patch(request.body as Partial<BackupSettings>, auth.user);
    },
  );
  app.post(
    "/api/v1/admin/backup/run",
    { schema: { tags: ["admin"], summary: "Start an encrypted backup", response: { ...problemResponses } } },
    async (request, reply) => {
      const auth = requireSuperadmin(request);
      return reply.code(202).send(await service.run(auth.user));
    },
  );
};
