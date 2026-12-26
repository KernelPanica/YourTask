import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, location, signIn } from "./helpers.js";

let app: FastifyInstance;
let webRoot: string;
afterEach(async () => {
  await app?.close();
  await rm(webRoot, { recursive: true, force: true });
});

test("the built web app is served for page navigation, API 404s stay Problem Details", async () => {
  webRoot = await mkdtemp(join(tmpdir(), "yourtask-web-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>YourTask</title>");
  app = await createTestApp({}, { webRoot });

  for (const url of ["/", "/login", "/spaces/test"]) {
    const page = await app.inject({ url, headers: { accept: "text/html" } });
    expect(page.statusCode, url).toBe(200);
    expect(page.body).toContain("<title>YourTask</title>");
  }
  const api = await app.inject({ url: "/api/v1/missing", headers: { accept: "text/html" } });
  expect(api.statusCode).toBe(404);
  expect(api.json().code).toBe("not_found");
});

test("maintenance keeps both administration entry points available for recovery", async () => {
  webRoot = await mkdtemp(join(tmpdir(), "yourtask-web-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>YourTask</title>");
  app = await createTestApp({}, { webRoot });
  const { user, response } = await signIn(app, { login: "admin", returnTo: "/settings/maintenance" });
  expect(location(response)).toBe("/settings/maintenance");
  const paused = await user.request("PATCH", "/api/v1/admin/maintenance", { enabled: true }, await csrf(user));
  expect(paused.statusCode).toBe(200);
  for (const url of ["/settings/backup", "/settings/maintenance"]) {
    const page = await app.inject({ url, headers: { accept: "text/html" } });
    expect(page.statusCode, url).toBe(200);
    expect(page.body).toContain("<title>YourTask</title>");
  }
  expect((await app.inject({ url: "/settings/site", headers: { accept: "text/html" } })).statusCode).toBe(503);
});
