import { afterEach, expect, test } from "vitest";
import { RedisSessionRepository } from "../src/auth/sessions-redis.js";
import { SessionStore } from "../src/auth/sessions.js";
import { migrate, openDatabase, orm } from "../src/db/index.js";
import { seedTestData } from "../src/testing/seed.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const url = process.env.TEST_REDIS_URL;
const stores: RedisSessionRepository[] = [];
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
});
test.skipIf(!url)(
  "Redis sessions share revocation, expire, preserve encryption and isolate installations",
  async () => {
    const namespace = randomUUID();
    const one = new RedisSessionRepository(url!, namespace),
      two = new RedisSessionRepository(url!, namespace),
      isolated = new RedisSessionRepository(url!, randomUUID());
    stores.push(one, two, isolated);
    const db = openDatabase(":memory:");
    await migrate(db);
    await seedTestData(db);
    try {
      const user = (await db.prepare("SELECT id FROM users LIMIT 1").get()) as { id: string };
      const secret = "test-secret-key-that-is-at-least-32-characters";
      const first = new SessionStore(orm(db), secret, 1, 30, one),
        second = new SessionStore(orm(db), secret, 1, 30, two);
      const session = await first.create({
        userId: user.id,
        method: "password",
        mfa: true,
        yourspaceToken: "secret-access-token",
        yourspaceTokenExpiresAt: Date.now() + 60000,
      });
      const auth = (await second.resolve(session.token))!;
      expect(auth.user.id).toBe(user.id);
      await one.patch(auth.session.id, { lastSeenAt: Date.now() - 120000 });
      expect((await second.resolve(session.token))!.session.lastSeenAt).toBeGreaterThan(Date.now() - 1000);
      expect(second.yourspaceToken(auth.session)).toBe("secret-access-token");
      expect(JSON.stringify(await two.list(user.id))).not.toContain("secret-access-token");
      expect(await isolated.list(user.id)).toEqual([]);
      expect(await second.revoke(user.id, auth.session.id)).toBe(true);
      await one.patch(auth.session.id, { lastSeenAt: Date.now() });
      expect(await first.resolve(session.token)).toBeNull();
      const next = await first.create({ userId: user.id, method: "password", mfa: false });
      const nextAuth = (await second.resolve(next.token))!;
      await two.patch(nextAuth.session.id, { lastSeenAt: Date.now() - 31 * 60000 });
      expect(await first.resolve(next.token)).toBeNull();
      await first.create({ userId: user.id, method: "password", mfa: false });
      await first.create({ userId: user.id, method: "password", mfa: false });
      expect(await second.revokeAll(user.id)).toBe(2);
      expect(await first.list(user.id, "")).toEqual([]);
      const short = await new SessionStore(orm(db), secret, 0.00001, 30, one).create({
        userId: user.id,
        method: "password",
        mfa: false,
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(await first.resolve(short.token)).toBeNull();
    } finally {
      await db.close();
    }
  },
);
test.skipIf(!url)("an unreachable session server rejects access without a local fallback", async () => {
  const repository = new RedisSessionRepository("redis://127.0.0.1:1", randomUUID());
  stores.push(repository);
  await expect(repository.ready()).rejects.toThrow(/unavailable|timed out/);
});

test.skipIf(!url || !process.env.TEST_REDIS_CONTAINER)(
  "server outage fails closed and the same store reconnects",
  async () => {
    const repository = new RedisSessionRepository(url!, randomUUID());
    stores.push(repository);
    const container = process.env.TEST_REDIS_CONTAINER!;
    try {
      execFileSync("docker", ["stop", "-t", "0", container]);
      await expect(async () => await repository.find("absent")).rejects.toThrow(/unavailable|timed out/);
    } finally {
      execFileSync("docker", ["start", container]);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await repository.find("absent")).toBeUndefined();
  },
  15000,
);
