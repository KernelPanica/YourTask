import type { Database } from "../src/db/index.js";
import { CSRF_HEADER } from "@yourtask/contracts";
import { expect, test } from "vitest";
import { isolatedPostgres } from "./postgres-isolation.js";
import { dimensionService } from "../src/directory/dimensions.js";
import type { Auth, UserRow } from "../src/auth/sessions.js";
import { randomUUID } from "node:crypto";
const url = process.env.TEST_POSTGRES_URL;
test.skipIf(!url)(
  "native PostgreSQL executes the product dimension repository CRUD and rolls back conflicts",
  async () => {
    const scope = await isolatedPostgres(url!);
    let db = scope.db;
    const viewer = { isTest: false, role: "superadmin" } as UserRow;
    const key = "pg-" + randomUUID();
    try {
      let service = dimensionService(db);
      const created = await service.create(viewer, {
        key,
        name: "PostgreSQL check",
        kind: "list",
        multiple: false,
        options: ["First", "Second"],
      });
      expect(created.options.map((o) => o.label)).toEqual(["First", "Second"]);
      const updated = await service.update(viewer, created.id, {
        name: "Updated PostgreSQL check",
        options: ["Second", "Third"],
      });
      expect(updated.name).toBe("Updated PostgreSQL check");
      expect(updated.options[0]?.id).toBe(created.options[1]?.id);
      await expect(
        async () => await service.create(viewer, { key, name: "Collision", kind: "list", multiple: false }),
      ).rejects.toThrow(/already used/);
      expect(await db.prepare("SELECT count(*) AS n FROM dimensions WHERE key = ?").get(key)).toEqual({ n: 1 });
      db = await scope.reopen();
      service = dimensionService(db);
      expect((await service.get(viewer, created.id)).name).toBe("Updated PostgreSQL check");
      expect((await service.list(viewer)).some((d) => d.id === created.id)).toBe(true);
      await service.remove(viewer, created.id);
      await expect(async () => await service.get(viewer, created.id)).rejects.toThrow(/not found/);
    } finally {
      await scope.close();
    }
  },
);

test.skipIf(!url)("the actual dimension HTTP plugin uses native PostgreSQL", async () => {
  const { default: Fastify } = await import("fastify");
  const { dimensionRoutes } = await import("../src/directory/dimensions.js");
  const scope = await isolatedPostgres(url!);
  const db = scope.db,
    app = Fastify();
  const { registerErrorHandling } = await import("../src/errors.js");
  registerErrorHandling(app);
  const viewer = { id: "pg-admin", isTest: false, role: "superadmin" } as UserRow;
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (request) => {
    request.auth = {
      session: { csrfToken: "pg-csrf", mfa: true },
      user: viewer,
    } as Auth;
  });
  await app.register(dimensionRoutes, { db: db as unknown as Database });
  try {
    const headers = { [CSRF_HEADER]: "pg-csrf" };
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/dimensions",
      headers,
      payload: { name: "Native PG HTTP", key: "pg-" + randomUUID(), kind: "list", multiple: false, options: ["Alpha"] },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/v1/dimensions/${id}`,
      headers,
      payload: { name: "Native PG updated" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().name).toBe("Native PG updated");
    expect((await app.inject(`/api/v1/dimensions/${id}`)).json().options).toHaveLength(1);
    expect((await app.inject({ method: "DELETE", url: `/api/v1/dimensions/${id}`, headers })).statusCode).toBe(204);
  } finally {
    try {
      await app.close();
    } finally {
      await scope.close();
    }
  }
});
