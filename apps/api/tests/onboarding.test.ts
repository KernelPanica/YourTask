import { readFileSync } from "node:fs";
import { openDatabase } from "../src/db/sqlite.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, client, type Client } from "./helpers.js";
let app: FastifyInstance;
let user: Client;
const visit = "/api/v1/me/onboarding/visit";
const outcome = "/api/v1/me/onboarding/outcome";
beforeEach(async () => {
  app = await createTestApp();
  user = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => {
  await app?.close();
});
const claim = async (viewer: Client) => viewer.request("POST", visit, undefined, await csrf(viewer));

test("first app visit is atomic and persists across new sessions and clients", async () => {
  // Authentication alone does not consume the first application visit.
  const secondDevice = (await signIn(app, { login: "anna" })).user;
  const claims = await Promise.all([claim(user), claim(secondDevice)]);
  expect(claims.every((response) => response.statusCode === 200)).toBe(true);
  expect(claims.map((response) => response.json().show).sort()).toEqual([false, true]);
  expect((await claim((await signIn(app, { login: "anna" })).user)).json()).toEqual({ show: false });
  const otherAccount = (await signIn(app, { login: "ben" })).user;
  expect((await claim(otherAccount)).json()).toEqual({ show: true });
});
test("skip and completion stay on the account; replay does not reset first visit", async () => {
  await claim(user);
  expect((await user.request("PUT", outcome, { outcome: "skipped" }, await csrf(user))).statusCode).toBe(204);
  expect(((await app.db.prepare("SELECT outcome FROM user_onboarding").get()) as { outcome: string }).outcome).toBe(
    "skipped",
  );
  expect((await claim(user)).json().show).toBe(false);
  expect((await user.request("PUT", outcome, { outcome: "completed" }, await csrf(user))).statusCode).toBe(204);
  expect(((await app.db.prepare("SELECT outcome FROM user_onboarding").get()) as { outcome: string }).outcome).toBe(
    "completed",
  );
});
test("requires authentication, CSRF, and a valid outcome", async () => {
  expect((await client(app).request("POST", visit)).statusCode).toBe(401);
  expect((await user.request("POST", visit)).statusCode).toBe(403);
  expect((await user.request("PUT", outcome, { outcome: "reset" }, await csrf(user))).statusCode).toBe(400);
});

test("migration treats previously signed-in accounts as returning and leaves unused accounts eligible", async () => {
  const db = openDatabase(":memory:");
  try {
    await db.exec("CREATE TABLE users (id text PRIMARY KEY, last_login_at integer)");
    await db.prepare("INSERT INTO users (id, last_login_at) VALUES (?, ?)").run("returning", 1797300000000);
    await db.prepare("INSERT INTO users (id, last_login_at) VALUES (?, ?)").run("unused", null);
    await db.exec(readFileSync(new URL("../drizzle/0046_account_onboarding.sql", import.meta.url), "utf8"));
    expect(await db.prepare("SELECT user_id, visited_at, outcome FROM user_onboarding").all()).toEqual([
      { user_id: "returning", visited_at: 1797300000000, outcome: null },
    ]);
  } finally {
    await db.close();
  }
});
