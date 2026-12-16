import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
for (const type of ["integrated", "redis"])
  test("session installation " + type, async () => {
    const root = await mkdtemp(join(tmpdir(), "task-sessions-"));
    try {
      await mkdir(join(root, "apps/api/src/auth"), { recursive: true });
      await mkdir(join(root, "apps/api/dist/auth"), { recursive: true });
      await writeFile(join(root, "apps/api/dist/auth/sessions-redis.js"), "external driver");
      execFileSync(process.execPath, [resolve("tools/install-sessions.mjs"), "--root", root, "--type", type]);
      const source = await readFile(join(root, "apps/api/src/auth/installed-sessions.ts"), "utf8");
      assert.equal(source.includes("import {RedisSessionRepository}"), type === "redis");
      assert.equal(JSON.parse(await readFile(join(root, "installation-sessions.json"), "utf8")).type, type);
      if (type === "integrated") await assert.rejects(access(join(root, "apps/api/dist/auth/sessions-redis.js")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
