import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { repoRoot } from "../src/config.js";

test("demo refuses installation settings before loading the API or touching another demo", () => {
  const root = mkdtempSync(join(tmpdir(), "yourtask-demo-test-"));
  try {
    const server = join(root, "tools/demo/server.mjs");
    const marker = join(root, "tools/demo/data/keep");
    const entry = join(root, "apps/api/dist/index.js");
    const result = join(root, "config.json");
    mkdirSync(dirname(marker), { recursive: true });
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(marker, "active demo");
    copyFileSync(join(repoRoot, "tools/demo/server.mjs"), server);
    writeFileSync(
      entry,
      `
      const e = process.env;
      require("node:fs").writeFileSync(e.RESULT, JSON.stringify([e.YOURTASK_PROFILE, e.YOURTASK_DATABASE_TYPE, e.HOST,
        e.YOURTASK_DATABASE_PATH, e.YOURTASK_OPS_WEBHOOK, e.YOURSPACE_ISSUER]));
    `,
    );
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, [server], { encoding: "utf8", env: { TMPDIR: root, RESULT: result, ...env } });
    for (const [name, value] of Object.entries({
      YOURTASK_PROFILE: "production",
      YOURTASK_DATABASE_URL: "postgres://demo.invalid/unused",
      YOURTASK_DATABASE_URL_FILE: join(root, "missing"),
      YOURTASK_DATABASE_TYPE: "postgres",
      YOURTASK_DATABASE_PATH: marker,
      YOURTASK_SESSION_TYPE: "redis",
      YOURTASK_ATTACHMENTS_PATH: dirname(marker),
    })) {
      const refused = run({ [name]: value });
      expect(refused.status).not.toBe(0);
      expect(existsSync(result)).toBe(false);
      expect(refused.stderr).toContain(name);
      expect(refused.stderr).not.toContain(value);
    }
    const ok = run({ YOURTASK_OPS_WEBHOOK: "unused", YOURSPACE_ISSUER: "unused" });
    expect(ok.status, ok.stderr).toBe(0);
    const config = JSON.parse(readFileSync(result, "utf8")) as string[];
    expect(config).toEqual(["development", "integrated", "127.0.0.1", expect.any(String), null, null]);
    expect(dirname(dirname(config[3]!))).toBe(root);
    expect(existsSync(dirname(config[3]!))).toBe(false);
    expect(readFileSync(marker, "utf8")).toBe("active demo");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
