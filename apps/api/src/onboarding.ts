import type { FastifyPluginAsync } from "fastify";
import { requireAuth } from "./auth/sessions.js";
import type { Database } from "./db/index.js";
import { problemResponses } from "./errors.js";

/** Account state deliberately outlives sessions and browser storage. */
export const onboardingRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  app.post(
    "/api/v1/me/onboarding/visit",
    {
      schema: {
        tags: ["me"],
        summary: "Claim the first application visit for the current account",
        response: {
          200: { type: "object", required: ["show"], properties: { show: { type: "boolean" } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { realUser, session } = requireAuth(request);
      // Viewing another person's workspace must not consume anyone's introduction.
      if (session.lensKind) return { show: false };
      const claimed = db
        .prepare(
          "INSERT INTO user_onboarding (user_id, visited_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING RETURNING user_id",
        )
        .get(realUser.id, Date.now());
      return { show: Boolean(claimed) };
    },
  );
  app.put(
    "/api/v1/me/onboarding/outcome",
    {
      schema: {
        tags: ["me"],
        summary: "Record completion or dismissal of the introduction",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["outcome"],
          properties: { outcome: { type: "string", enum: ["completed", "skipped"] } },
        },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { realUser } = requireAuth(request);
      const { outcome } = request.body as { outcome: "completed" | "skipped" };
      db.prepare("UPDATE user_onboarding SET outcome = ?, finished_at = ? WHERE user_id = ?").run(
        outcome,
        Date.now(),
        realUser.id,
      );
      return reply.code(204).send();
    },
  );
};
