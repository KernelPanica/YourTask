import type { FastifyInstance } from "fastify";
import type { SpaceLifecycleReview } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth, requireSuperadmin } from "../auth/sessions.js";
import { spaceLifecycleService } from "./lifecycle.js";
import { requireActiveSpace } from "./lifecycle-state.js";
import { idParams } from "../directory/common.js";
import { problemResponses } from "../errors.js";

export function registerSpaceLifecycle(app: FastifyInstance, db: Database) {
  const service = spaceLifecycleService(db);
  const viewer = (request: Parameters<typeof requireAuth>[0]) => {
    const auth = requireAuth(request);
    if (auth.user.role === "superadmin") requireSuperadmin(request);
    return auth.user;
  };
  // Includes space-owned APIs registered by other domains, e.g. roles, milestones,
  // pins and workflow editors. Recovery is deliberately a separate surface.
  app.addHook("preHandler", async (request) => {
    const url = request.routeOptions.url ?? "";
    if (!url.startsWith("/api/v1/spaces/:") || url.includes("/lifecycle")) return;
    const p = request.params as { id?: string; spaceId?: string };
    const id = p.id ?? p.spaceId;
    if (id) await requireActiveSpace(db, id);
  });
  const loose = { type: "object", additionalProperties: true };
  const schema = { tags: ["spaces"], params: idParams, response: { 200: loose, ...problemResponses } };
  app.get(
    "/api/v1/spaces-deleted",
    { schema: { tags: ["spaces"], response: { 200: loose, ...problemResponses } } },
    async (req) => service.list(viewer(req)),
  );
  app.get("/api/v1/spaces/:id/lifecycle", { schema }, async (req) =>
    service.inventory(viewer(req), (req.params as { id: string }).id),
  );
  app.get("/api/v1/spaces/:id/lifecycle/history", { schema }, async (req) =>
    service.history(viewer(req), (req.params as { id: string }).id),
  );
  app.post(
    "/api/v1/spaces/:id/lifecycle/preview",
    {
      schema: {
        ...schema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "reason", "dispositions", "acknowledgeExternalReferences"],
          properties: {
            kind: { type: "string", enum: ["delete", "restore"] },
            reason: { type: "string", minLength: 1, maxLength: 2000 },
            dispositions: { type: "object", additionalProperties: { type: "string", enum: ["retain_inactive"] } },
            acknowledgeExternalReferences: { type: "boolean" },
            resumeAutomations: { type: "boolean" },
          },
        },
      },
    },
    async (req) => service.preview(viewer(req), (req.params as { id: string }).id, req.body as SpaceLifecycleReview),
  );
  app.post("/api/v1/space-lifecycle-plans/:id/cancel", { schema }, async (req) =>
    service.cancel(viewer(req), (req.params as { id: string }).id),
  );
  app.post(
    "/api/v1/space-lifecycle-plans/:id/confirm",
    {
      schema: {
        ...schema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "count"],
          properties: { name: { type: "string", maxLength: 200 }, count: { type: "integer", minimum: 0 } },
        },
      },
    },
    async (req) => {
      const b = req.body as { name: string; count: number };
      return service.confirm(viewer(req), (req.params as { id: string }).id, b.name, b.count);
    },
  );
}
