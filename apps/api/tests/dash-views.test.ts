import { test, expect } from "vitest";
import Fastify from "fastify";
import { registerDashViews } from "../src/integrations/dash-views.js";
import type { TqlService } from "../src/tickets/tql-service.js";
import type { UserRow } from "../src/auth/sessions.js";
test("dashboard exposes only viewer's shared filters and omits owner data", async () => {
  const app = Fastify();
  const viewer = { id: "one" } as UserRow;
  let revoked = false;
  registerDashViews(
    app,
    {
      filters: async (who: UserRow) => {
        expect(who).toBe(viewer);
        const common = {
          id: "f",
          name: "Team",
          query: "priority = urgent",
          shared: true,
          spaceId: "visible",
          owner: { name: "Private" },
        };
        return revoked ? [] : [common, { ...common, shared: false, name: "Mine" }];
      },
    } as unknown as TqlService,
    async () => viewer,
  );
  try {
    const get = async () => (await app.inject({ url: "/api/v1/integrations/yourdash/shared-views" })).json();
    expect(await get()).toEqual({ items: [{ id: "f", name: "Team", query: "priority = urgent", spaceId: "visible" }] });
    revoked = true;
    expect(await get()).toEqual({ items: [] });
  } finally {
    await app.close();
  }
});
