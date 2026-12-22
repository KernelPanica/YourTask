import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
test("Fluent glyph and style survive create, update and reload with existing permissions", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const created = await admin.request(
    "POST",
    "/api/v1/ticket-types",
    { name: "Icon persistence fixture", color: "#123456", icon: "fluent:xbox-controller:filled", iconColor: "#FACC15" },
    await csrf(admin),
  );
  expect(created.statusCode).toBe(201);
  const type = created.json();
  expect(type.icon).toBe("fluent:xbox-controller:filled");
  const saved = await admin.request(
    "PATCH",
    "/api/v1/ticket-types/" + type.id,
    { icon: "fluent:accessibility:regular", iconColor: null },
    await csrf(admin),
  );
  expect(saved.statusCode).toBe(200);
  const loaded = (await admin.request("GET", "/api/v1/ticket-types/" + type.id)).json();
  expect(loaded.icon).toBe("fluent:accessibility:regular");
  expect(loaded.iconColor).toBeNull();
  const unknown = await admin.request(
    "PATCH",
    "/api/v1/ticket-types/" + type.id,
    { icon: "fluent:not-real:filled" },
    await csrf(admin),
  );
  expect(unknown.statusCode).toBe(400);
  const member = (await signIn(app, { login: "anna" })).user;
  expect(
    (
      await member.request(
        "PATCH",
        "/api/v1/ticket-types/" + type.id,
        { icon: "fluent:bug:filled" },
        await csrf(member),
      )
    ).statusCode,
  ).toBe(403);
});
