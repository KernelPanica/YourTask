import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app.close());
const post = async (path: string, payload: unknown) => admin.request("POST", path, payload, await csrf(admin));
test("source links preserve text, deduplicate retries, reject unsafe URLs and require authentication", async () => {
  const created = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-bug",
    title: "Source",
    description: "Existing text",
  });
  expect(created.statusCode).toBe(201);
  const ticket = created.json();
  const patched = await admin.request(
    "PATCH",
    `/api/v1/tickets/${ticket.key}`,
    { version: ticket.version, description: "Existing text" },
    await csrf(admin),
  );
  expect(patched.statusCode).toBe(200);
  const path = `/api/v1/tickets/${ticket.key}/source-links`;
  for (const provider of ["gitea", "perforce"]) {
    const body = { provider, url: `https://source.example/${provider}/123` };
    expect((await post(path, body)).statusCode).toBe(201);
    expect((await post(path, body)).statusCode).toBe(200);
  }
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json().description).toBe("Existing text");
  const comments = (await admin.request("GET", `/api/v1/tickets/${ticket.key}/comments`)).json().items;
  expect(comments).toHaveLength(2);
  const profiles = (await app.db.prepare("SELECT id,rights FROM access_profiles WHERE key != 'superadmin'").all()) as {
    id: string;
    rights: string;
  }[];
  for (const profile of profiles) {
    await app.db
      .prepare("UPDATE access_profiles SET rights = ? WHERE id = ?")
      .run(JSON.stringify({ ...JSON.parse(profile.rights), comment: [] }), profile.id);
  }
  const anna = (await signIn(app, { login: "anna" })).user;
  const denied = await anna.request(
    "POST",
    path,
    { provider: "gitea", url: "https://source.example/gitea/123" },
    await csrf(anna),
  );
  expect([403, 404]).toContain(denied.statusCode);
  expect(comments[0].body).toBe("[Gitea](<https://source.example/gitea/123>)");
  expect((await post(path, { provider: "gitea", url: "javascript:alert(1)" })).statusCode).toBe(400);
  expect(
    (await app.inject({ method: "POST", url: path, payload: { provider: "gitea", url: "https://source.example/1" } }))
      .statusCode,
  ).toBe(401);
  expect(
    (await post("/api/v1/tickets/AOS-999999/source-links", { provider: "gitea", url: "https://source.example/1" }))
      .statusCode,
  ).toBe(404);
});
test("internal playtest type and template create an authenticated ticket in the selected space", async () => {
  const template = (await app.db
    .prepare("SELECT id, description FROM ticket_templates WHERE type_id = 'type-playtest-bug'")
    .get()) as { id: string; description: string };
  expect(template.description).toContain("Шаги воспроизведения");
  const response = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-playtest-bug",
    templateId: template.id,
    title: "Playtest report",
  });
  expect(response.statusCode, response.body).toBe(201);
  expect(response.json()).toMatchObject({
    spaceId: "space-production",
    typeId: "type-playtest-bug",
    description: template.description,
  });
});
