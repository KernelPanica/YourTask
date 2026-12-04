import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, client, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let databaseDir: string | undefined;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => {
  await app?.close();
  if (databaseDir) rmSync(databaseDir, { recursive: true, force: true });
  databaseDir = undefined;
});
const path = "/api/v1/process-hints";
const body = {
  textRu: "Перед началом согласуем задачу",
  textEn: "Agree on the task before starting",
  regulationUrl: "https://wiki.example.test/process",
};
async function save(user: Client, target = "type/type-story", input: unknown = body) {
  return user.request("PUT", `${path}/${target}`, input, await csrf(user));
}

test("authenticated readers see persisted edits, upsert and removal across new sessions", async () => {
  expect((await client(app).request("GET", path)).statusCode).toBe(401);
  expect((await save(admin)).statusCode).toBe(200);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await anna.request("GET", path)).json().items).toEqual([expect.objectContaining(body)]);
  expect((await save(admin, "type/type-story", { ...body, textRu: "Обновлено" })).statusCode).toBe(200);
  expect(app.db.prepare("SELECT count(*) AS n FROM process_hints").get()).toEqual({ n: 1 });
  const fresh = (await signIn(app, { login: "admin" })).user;
  expect((await fresh.request("GET", path)).json().items[0].textRu).toBe("Обновлено");
  expect((await admin.request("DELETE", `${path}/type/type-story`, undefined, await csrf(admin))).statusCode).toBe(204);
  expect((await anna.request("GET", path)).json().items).toEqual([]);
});

test("server checks editor rights, CSRF, and unknown targets", async () => {
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await save(anna)).statusCode).toBe(403);
  expect((await anna.request("DELETE", `${path}/type/type-story`, undefined, await csrf(anna))).statusCode).toBe(403);
  expect((await admin.request("PUT", `${path}/type/type-story`, body)).statusCode).toBe(403);
  expect((await save(admin, "type/missing")).statusCode).toBe(404);
});

test("rejects unsafe URLs and empty guidance; accepts optional link and one language", async () => {
  for (const url of [
    "http://wiki.example.test/process",
    "/wiki/doc",
    "javascript:alert(1)",
    "//evil.test",
    "/\\evil.test",
    "https://user:pass@wiki.test",
    "https://wiki.test/\nabc",
  ]) {
    expect((await save(admin, "type/type-story", { ...body, regulationUrl: url })).statusCode).toBe(400);
  }
  expect((await save(admin, "type/type-story", { textRu: " ", textEn: " " })).statusCode).toBe(400);
  expect(
    (await save(admin, "type/type-story", { textRu: "Процесс", textEn: "", regulationUrl: null })).statusCode,
  ).toBe(200);
});

test("space configure right edits only scoped status", async () => {
  const anna = (await signIn(app, { login: "anna" })).user;
  const space = app.db.prepare("SELECT id FROM spaces WHERE is_test=1 LIMIT 1").get() as { id: string };
  app.db.prepare("DELETE FROM access_grants").run();
  const now = Date.now();
  app.db
    .prepare("INSERT INTO status_schemes(id,type_id,space_id,strict_order,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .run("hint-scheme", "type-story", space.id, 0, now, now);
  app.db
    .prepare(
      "INSERT INTO scheme_statuses(id,scheme_id,name,category,position) VALUES('hint-status','hint-scheme','Ready','queue',0)",
    )
    .run();
  const annaId = (
    app.db.prepare("SELECT id FROM users WHERE yourspace_subject = 'ys-test-anna'").get() as { id: string }
  ).id;
  app.db
    .prepare(
      "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES('hint-grant','profile-space-admin','person',?, ?, ?)",
    )
    .run(annaId, space.id, now);
  expect((await save(anna, "status/hint-status")).statusCode).toBe(200);
  const ben = (await signIn(app, { login: "ben" })).user;
  const hidden = (await ben.request("GET", path)).json();
  expect(hidden.targets.some((target: { targetId: string }) => target.targetId === "hint-status")).toBe(false);
  expect(hidden.items).toEqual([]);
  expect((await save(ben, "status/hint-status")).statusCode).toBe(404);
  expect((await save(anna)).statusCode).toBe(403);
});

test("guidance survives application restart and migration is idempotent", async () => {
  await app.close();
  databaseDir = mkdtempSync(join(tmpdir(), "yourtask-process-"));
  const databasePath = join(databaseDir, "app.sqlite");
  app = await createTestApp({ databasePath });
  admin = (await signIn(app, { login: "admin" })).user;
  expect((await save(admin)).statusCode).toBe(200);
  await app.close();
  app = await createTestApp({ databasePath });
  const reader = (await signIn(app, { login: "anna" })).user;
  expect((await reader.request("GET", path)).json().items).toEqual([expect.objectContaining(body)]);
});
