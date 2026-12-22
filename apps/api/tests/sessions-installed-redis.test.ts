import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionType } from "../src/auth/installed-sessions.js";
import { createTestApp, signIn, me, client, csrf } from "./helpers.js";
test.skipIf(sessionType !== "redis" || !process.env.TEST_REDIS_URL)(
  "installed Redis app signs in, shares sessions across restart, revokes and logs out",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "task-redis-app-"));
    const config = {
      databasePath: join(dir, "task.db"),
      sessionType: "redis" as const,
      sessionUrl: process.env.TEST_REDIS_URL!,
      sessionNamespace: randomUUID(),
    };
    let app = await createTestApp(config);
    try {
      const first = (await signIn(app)).user;
      const second = (await signIn(app)).user;
      const firstSession = (await me(first)).json().session.id;
      await app.close();
      app = await createTestApp(config);
      const restarted = client(app, first.jar),
        other = client(app, second.jar);
      expect((await me(restarted)).statusCode).toBe(200);
      const otherSession = (await me(other)).json().session.id;
      expect(
        (await restarted.request("DELETE", `/api/v1/me/sessions/${otherSession}`, undefined, await csrf(restarted)))
          .statusCode,
      ).toBe(204);
      expect((await me(other)).statusCode).toBe(401);
      expect((await me(restarted)).json().session.id).toBe(firstSession);
      expect(
        (await restarted.request("POST", "/api/v1/auth/logout", undefined, await csrf(restarted))).statusCode,
      ).toBe(204);
      expect((await me(restarted)).statusCode).toBe(401);
      expect(await app.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
