import type { FastifyPluginAsync } from "fastify";
import type { Database } from "../db/index.js";
import { changeBus } from "../events.js";
import { requireAuth } from "../auth/sessions.js";
import { AppError, problemResponses } from "../errors.js";
import { accessService } from "../access/service.js";
import { scanOverload } from "./notifications.js";
import { workload } from "./service.js";

export const wipRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const timer = setInterval(() => {
    try {
      scanOverload(db);
    } catch (error) {
      app.log.error({ err: error }, "Overload scan failed");
    }
  }, 60_000);
  timer.unref();
  let queued: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    if (!queued) {
      queued = setTimeout(() => {
        queued = undefined;
        try {
          scanOverload(db);
        } catch (error) {
          app.log.error({ err: error }, "Overload scan failed");
        }
      }, 1000);
      queued.unref();
    }
  };
  changeBus(db).on("tickets", changed);
  app.addHook("onClose", async () => {
    clearInterval(timer);
    if (queued) clearTimeout(queued);
    changeBus(db).off("tickets", changed);
  });
  const response = { 200: { type: "object", additionalProperties: true }, ...problemResponses };
  app.get(
    "/api/v1/wip",
    {
      schema: {
        tags: ["boards"],
        summary: "Personal workload across spaces, restricted to the viewer and their responsibility",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { spaceId: { type: "string", maxLength: 64 } },
        },
        response,
      },
    },
    async (request) => workload(db, requireAuth(request).user, (request.query as { spaceId?: string }).spaceId),
  );
  const settings = () =>
    db
      .prepare(
        "SELECT default_norm AS defaultNorm,window_minutes AS windowMinutes,team_share AS teamShare,digest_hour AS digestHour FROM wip_settings WHERE id=1",
      )
      .get();
  app.get("/api/v1/wip/settings", { schema: { tags: ["boards"], response } }, async (request) => {
    requireAuth(request);
    return settings();
  });
  app.put(
    "/api/v1/wip/settings",
    {
      schema: {
        tags: ["boards"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["defaultNorm", "windowMinutes", "teamShare", "digestHour"],
          properties: {
            defaultNorm: { type: "integer", minimum: 1, maximum: 1000 },
            windowMinutes: { type: "integer", minimum: 0, maximum: 1440 },
            teamShare: { type: "integer", minimum: 1, maximum: 100 },
            digestHour: { type: "integer", minimum: 0, maximum: 23 },
          },
        },
        response,
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      if (viewer.role !== "superadmin" || viewer.lensProfileId)
        throw new AppError(403, "forbidden", "Only an administrator changes workload settings");
      const input = request.body as {
        defaultNorm: number;
        windowMinutes: number;
        teamShare: number;
        digestHour: number;
      };
      db.prepare("UPDATE wip_settings SET default_norm=?,window_minutes=?,team_share=?,digest_hour=? WHERE id=1").run(
        input.defaultNorm,
        input.windowMinutes,
        input.teamShare,
        input.digestHour,
      );
      scanOverload(db);
      return settings();
    },
  );
  app.put(
    "/api/v1/wip/mode",
    {
      schema: {
        tags: ["boards"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["mode"],
          oneOf: [{ required: ["spaceId"] }, { required: ["teamId"] }],
          properties: {
            mode: { type: "string", enum: ["warn", "block"] },
            spaceId: { type: "string", maxLength: 64 },
            teamId: { type: "string", maxLength: 64 },
          },
        },
        response,
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const input = request.body as { spaceId?: string; teamId?: string; mode: "warn" | "block" };
      const allowed =
        !viewer.lensProfileId &&
        (viewer.role === "superadmin" ||
          (input.spaceId && accessService(db).spaceRights(viewer, input.spaceId).has("wip_override")));
      if (!allowed) throw new AppError(403, "forbidden", "Only an administrator changes workload modes");
      const result = db
        .prepare(`UPDATE ${input.spaceId ? "spaces" : "feature_teams"} SET wip_mode=? WHERE id=? AND (? OR is_test=0)`)
        .run(input.mode, input.spaceId ?? input.teamId, +viewer.isTest);
      if (!result.changes) throw new AppError(404, "not_found", "Space or team not found");
      return { mode: input.mode };
    },
  );
};
