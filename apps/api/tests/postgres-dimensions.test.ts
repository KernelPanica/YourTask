import { CSRF_HEADER } from "@yourtask/contracts";
import { expect, test } from "vitest";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import { dimensionService } from "../src/directory/dimensions.js";
import type { UserRow } from "../src/auth/sessions.js";
import { randomUUID } from "node:crypto";
const url = process.env.TEST_POSTGRES_URL;
test.skipIf(!url)(
  "native PostgreSQL executes the product dimension repository CRUD and rolls back conflicts",
  async () => {
    let db = new PostgresSliceDatabase(url!);
    const viewer = { isTest: false, role: "superadmin" } as UserRow;
    const key = "pg-" + randomUUID();
    let createdId: string | undefined;
    try {
      let service = dimensionService(db);
      const created = service.create(viewer, {
        key,
        name: "PostgreSQL check",
        kind: "list",
        multiple: false,
        options: ["First", "Second"],
      });
      createdId = created.id;
      expect(created.options.map((o) => o.label)).toEqual(["First", "Second"]);
      const updated = service.update(viewer, created.id, {
        name: "Updated PostgreSQL check",
        options: ["Second", "Third"],
      });
      expect(updated.name).toBe("Updated PostgreSQL check");
      expect(updated.options[0]?.id).toBe(created.options[1]?.id);
      expect(() => service.create(viewer, { key, name: "Collision", kind: "list", multiple: false })).toThrow(
        /already used/,
      );
      expect(db.prepare("SELECT count(*) AS n FROM dimensions WHERE key = ?").get(key)).toEqual({ n: 1 });
      await db.close();
      db = new PostgresSliceDatabase(url!);
      service = dimensionService(db);
      expect(service.get(viewer, created.id).name).toBe("Updated PostgreSQL check");
      expect(service.list(viewer).some((d) => d.id === created.id)).toBe(true);
      service.remove(viewer, created.id);
      createdId = undefined;
      expect(() => service.get(viewer, created.id)).toThrow(/not found/);
    } finally {
      if (createdId) db.prepare("DELETE FROM dimensions WHERE id = ?").run(createdId);
      await db.close();
    }
  },
);

test.skipIf(!url)("the actual dimension HTTP plugin uses native PostgreSQL", async () => {
  const { default: Fastify } = await import("fastify");
  const { dimensionRoutes } = await import("../src/directory/dimensions.js");
  const db = new PostgresSliceDatabase(url!),
    app = Fastify();
  const { registerErrorHandling } = await import("../src/errors.js");
  registerErrorHandling(app);
  const viewer = { id: "pg-admin", isTest: false, role: "superadmin" } as UserRow;
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (request) => {
    request.auth = {
      session: { csrfToken: "pg-csrf", mfa: true, lensKind: null },
      user: viewer,
      realUser: viewer,
    } as import("../src/auth/sessions.js").Auth;
  });
  await app.register(dimensionRoutes, { db: db as unknown as import("../src/db/index.js").Database });
  let id: string | undefined;
  try {
    const headers = { [CSRF_HEADER]: "pg-csrf" };
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/dimensions",
      headers,
      payload: { name: "Native PG HTTP", key: "pg-" + randomUUID(), kind: "list", multiple: false, options: ["Alpha"] },
    });
    expect(created.statusCode).toBe(201);
    id = created.json().id;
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
    id = undefined;
  } finally {
    if (id) db.prepare("DELETE FROM dimensions WHERE id = ?").run(id);
    await app.close();
    await db.close();
  }
});
