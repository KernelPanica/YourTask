import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { migrate, openDatabase } from "../src/db/index.js";

const cli = resolve("src/import/cli.ts");
function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--conditions", "development", "--import", "tsx", cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("PostgreSQL dry run and implicit attachment storage are rejected before connection or report creation", () => {
  const dir = mkdtempSync(join(tmpdir(), "yourtask-import-guard-"));
  try {
    const report = join(dir, "report.json");
    const args = ["--database-url-env", "FIXTURE_URL", "--taiga", join(dir, "missing.json"), "--report", report];
    const env = { FIXTURE_URL: "postgres://fixture:secret@127.0.0.1:1/unreachable" };
    const dry = run(args, env);
    expect(dry.status).toBe(1);
    expect(dry.stderr).toContain("PostgreSQL dry run is not supported");
    expect(dry.stderr).toContain("pg_dump/pg_restore");
    expect(dry.stderr).not.toContain("secret");
    expect(run([...args, "--apply"], env).stderr).toContain("explicit --attachments");
    expect(() => readFileSync(report)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite dry run imports a private copy and leaves the original database unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "yourtask-import-cli-"));
  const path = join(dir, "source.sqlite");
  const db = openDatabase(path);
  try {
    await migrate(db);
    const source = join(dir, "taiga.json");
    const config = join(dir, "config.json");
    const report = join(dir, "report.json");
    writeFileSync(
      source,
      JSON.stringify({
        name: "General",
        slug: "general",
        tasks: [
          {
            ref: 1,
            subject: "Synthetic CLI fixture",
            status: "Creation",
            created_date: "2024-01-02T03:04:05Z",
          },
        ],
      }),
    );
    writeFileSync(config, JSON.stringify({ profile: "aos-legacy", statusMap: { General: { Creation: "Creation" } } }));
    const result = run(["--db", path, "--taiga", source, "--config", config, "--report", report]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(report, "utf8"))).toMatchObject({
      mode: "dry-run",
      reconciliation: { ticket: { source: 1, present: 1, missing: [] } },
    });
    expect(await db.prepare("SELECT count(*) n FROM tickets").get()).toEqual({ n: 0 });
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preview reads unknown source projects and statuses without a database or output writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "yourtask-import-preview-"));
  try {
    const source = join(dir, "project.json");
    writeFileSync(
      source,
      JSON.stringify([
        { name: "General", tasks: [{ ref: 1, subject: "Preview", status: "Unknown", created_date: "2024-01-01" }] },
      ]),
    );
    const before = readFileSync(source);
    const result = run(["--preview", "--taiga", source]);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      preview: true,
      tickets: [],
      projects: [
        { name: "General", mapping: null, statuses: [{ source: "Unknown", target: null, requiresDecision: true }] },
      ],
    });
    expect(readFileSync(source)).toEqual(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
