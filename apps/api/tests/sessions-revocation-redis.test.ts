import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createClient } from "@redis/client";

// Select the same repository factory emitted by tools/install-sessions.mjs for Redis.
vi.mock("../src/auth/installed-sessions.js", async () => {
  const { RedisSessionRepository } = await import("../src/auth/sessions-redis.js");
  return {
    sessionType: "redis",
    createSessionRepository: (_orm: unknown, config: { sessionUrl: string; sessionNamespace: string }) =>
      new RedisSessionRepository(config.sessionUrl, config.sessionNamespace),
  };
});
import { client, createTestApp, csrf, me, signIn } from "./helpers.js";

const url = process.env.TEST_REDIS_URL;
test.skipIf(!url)(
  "Redis endpoints revoke only the intended user's sessions without extending metadata TTL",
  async () => {
    const namespace = randomUUID();
    const base = `yourtask:{${namespace}}:sessions:`;
    const redis = createClient({ url: url! });
    await redis.connect();
    const root = await mkdtemp(join(tmpdir(), "task-redis-session-contract-"));
    const config = {
      databasePath: join(root, "task.db"),
      sessionType: "redis" as const,
      sessionUrl: url!,
      sessionNamespace: namespace,
    };
    let app = await createTestApp(config);
    try {
      const firstJar = (await signIn(app, { login: "anna" })).user.jar;
      const secondJar = (await signIn(app, { login: "anna" })).user.jar;
      const outsiderJar = (await signIn(app, { login: "ben" })).user.jar;
      await app.close();
      app = await createTestApp(config);
      const first = client(app, firstJar),
        second = client(app, secondJar),
        outsider = client(app, outsiderJar);
      const a = (await me(first)).json(),
        b = (await me(second)).json(),
        other = (await me(outsider)).json();
      expect(a.user.id).toBe(b.user.id);
      expect(a.session.id).not.toBe(b.session.id);
      expect(a.csrfToken).not.toBe(b.csrfToken);
      for (const [device, currentId] of [
        [first, a.session.id],
        [second, b.session.id],
      ] as const) {
        const list = (await device.request("GET", "/api/v1/me/sessions")).json().items;
        expect(list).toHaveLength(2);
        expect(list.filter((item: { current: boolean }) => item.current)).toEqual([
          expect.objectContaining({ id: currentId }),
        ]);
      }
      const index = `${base}user:${a.user.id}`,
        firstKey = `${base}record:${a.session.id}`;
      expect(await redis.sendCommand(["PEXPIRE", index, "60000"])).toBe(1);
      expect(await redis.sendCommand(["PEXPIRE", firstKey, "60000"])).toBe(1);
      const record = JSON.parse((await redis.get(firstKey))!);
      record.lastSeenAt = Date.now() - 120_000;
      await redis.sendCommand(["SET", firstKey, JSON.stringify(record), "KEEPTTL"]);
      const indexBefore = Number(await redis.sendCommand(["PTTL", index])),
        recordBefore = Number(await redis.sendCommand(["PTTL", firstKey]));
      const response = await first.request("POST", "/api/v1/me/sessions/revoke-others", undefined, await csrf(first));
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ revoked: 1 });
      expect((await me(first)).statusCode).toBe(200);
      expect((await me(second)).statusCode).toBe(401);
      expect((await me(outsider)).statusCode).toBe(200);
      expect(Number(await redis.sendCommand(["PTTL", index]))).toBeLessThanOrEqual(indexBefore);
      expect(Number(await redis.sendCommand(["PTTL", firstKey]))).toBeLessThanOrEqual(recordBefore);
      expect(JSON.parse((await redis.get(firstKey))!).lastSeenAt).toBeGreaterThan(record.lastSeenAt);
      expect(await redis.sendCommand(["EXISTS", `${base}record:${b.session.id}`])).toBe(0);
      expect(await redis.sendCommand(["EXISTS", `${base}record:${other.session.id}`])).toBe(1);
      const third = (await signIn(app, { login: "anna" })).user;
      const revoked = await first.request("POST", "/api/v1/me/sessions/revoke-all", undefined, await csrf(first));
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json()).toEqual({ revoked: 2 });
      expect((await me(first)).statusCode).toBe(401);
      expect((await me(third)).statusCode).toBe(401);
      expect((await me(outsider)).statusCode).toBe(200);
      expect(await app.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    } finally {
      await app.close();
      const keys = await redis.keys(`${base}*`);
      if (keys.length) await redis.del(keys);
      await redis.quit();
      await rm(root, { recursive: true, force: true });
    }
  },
);
