import { makeReader } from "./scenario-rights.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, client, type Client } from "./helpers.js";

import { createRestartableTestFixture } from "./database-fixture.js";

let fixture: Awaited<ReturnType<typeof createRestartableTestFixture>>;
const siteUrls = { yourwiki: "https://wiki.example.test/" };
let app: FastifyInstance;
let admin: Client;
let databaseDir: string | undefined;
beforeEach(async () => {
  fixture = await createRestartableTestFixture();
  app = await fixture.createApp({ siteUrls });
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => {
  try {
    await app?.close();
  } finally {
    await fixture?.close();
  }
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
  expect(await app.db.prepare("SELECT count(*) AS n FROM process_hints").get()).toEqual({ n: 1 });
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
    "https://other.example.test/process",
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
  const space = (await app.db.prepare("SELECT id FROM spaces WHERE is_test=1 LIMIT 1").get()) as { id: string };
  await app.db.prepare("DELETE FROM access_grants").run();
  const now = Date.now();
  await app.db
    .prepare("INSERT INTO status_schemes(id,type_id,space_id,strict_order,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .run("hint-scheme", "type-story", space.id, 0, now, now);
  await app.db
    .prepare(
      "INSERT INTO scheme_statuses(id,scheme_id,name,category,position) VALUES('hint-status','hint-scheme','Ready','queue',0)",
    )
    .run();
  const annaId = (
    (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject = 'ys-test-anna'").get()) as { id: string }
  ).id;
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES('hint-grant','profile-space-admin','person',?, ?, ?)",
    )
    .run(annaId, space.id, now);
  expect((await save(anna, "status/hint-status")).statusCode).toBe(200);
  const ben = (await signIn(app, { login: "ben" })).user;
  await makeReader(app, ben);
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
  app = await fixture.createApp({ databasePath, siteUrls });
  admin = (await signIn(app, { login: "admin" })).user;
  expect((await save(admin)).statusCode).toBe(200);
  await app.close();
  app = await fixture.createApp({ databasePath, siteUrls });
  const reader = (await signIn(app, { login: "anna" })).user;
  expect((await reader.request("GET", path)).json().items).toEqual([expect.objectContaining(body)]);
});

test("uses the public Wiki installation mount and hides old links after reconfiguration", async () => {
  await app.close();
  app = await createTestApp({
    siteUrls: { yourwiki: "https://portal.example.test/wiki" },
  });
  admin = (await signIn(app, { login: "admin" })).user;
  for (const url of [
    "https://api.example.test/wiki/a",
    "https://wiki.example.test/process",
    "https://portal.example.test/wiki-other/a",
    "https://portal.example.test/wiki/../a",
  ]) {
    expect((await save(admin, undefined, { ...body, regulationUrl: url })).statusCode).toBe(400);
  }
  const link = "https://portal.example.test/wiki/documents/42?mode=read#rules";
  expect((await save(admin, undefined, { ...body, regulationUrl: link })).json().regulationUrl).toBe(link);
  await app.db.prepare("UPDATE process_hints SET regulation_url=?").run("https://old.example.test/a");
  const hint = (await admin.request("GET", path)).json().items[0];
  expect(hint.regulationUrl).toBeNull();
  expect(hint.textEn).toBe(body.textEn);
});

test("installation without a public Wiki address can save guidance without a link", async () => {
  await app.close();
  app = await createTestApp({ yourwiki: { mode: "off" }, siteUrls: {} });
  admin = (await signIn(app, { login: "admin" })).user;
  expect((await save(admin)).statusCode).toBe(400);
  expect((await save(admin, undefined, { ...body, regulationUrl: "" })).statusCode).toBe(200);
});

test("pinning remains independent of the configured regulation site", async () => {
  const { id } = (await app.db.prepare("SELECT id FROM spaces WHERE is_test=1 LIMIT 1").get()) as { id: string };
  const path = "/api/v1/spaces/" + id + "/pinned-links";
  const headers = await csrf(admin);
  for (const url of [
    "https://other.example.test/rules",
    "http://intranet.example.test/manual",
    "/boards/42?sort=id#top",
  ]) {
    const result = await admin.request("POST", path, { title: "Reference", url }, headers);
    expect(result.statusCode).toBe(201);
    expect(result.json().url).toBe(url);
  }
  expect((await admin.request("POST", path, { title: "Empty", url: "" }, headers)).statusCode).toBe(400);
});
