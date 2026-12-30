import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { TqlService } from "../tickets/tql-service.js";
import type { UserRow } from "../auth/sessions.js";
export function registerDashViews(
  app: FastifyInstance,
  tql: TqlService,
  identify: (request: FastifyRequest, reply: FastifyReply) => Promise<UserRow>,
  catalog: (
    viewer: UserRow,
  ) => Promise<{ id: string; originBoardId: string; name: string; query: string; version: number }[]> = async () => [],
) {
  app.get("/api/v1/integrations/yourdash/shared-views", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const viewer = await identify(request, reply);
    const filters = await tql.filters(viewer);
    return {
      items: [
        ...(await catalog(viewer)),
        ...filters
          .filter((f) => f.shared && f.spaceId)
          .map(({ id, name, query, spaceId }) => ({ id, name, query, spaceId })),
      ],
    };
  });
}
