import { createHash } from "node:crypto";
import { writeTaiga } from "../src/import/taiga-writer.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import BetterSqlite3 from "better-sqlite3";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { backupService, stageBackup } from "../src/backup/service.js";
import { createTestApp, csrf, signIn } from "./helpers.js";

let root: string;
let db: Database;
let oldGpgHome: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yourtask-backup-test-"));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "off-host"));
  mkdirSync(join(root, "gnupg"), { mode: 0o700 });
  oldGpgHome = process.env.GNUPGHOME;
  process.env.GNUPGHOME = join(root, "gnupg");
  writeFileSync(join(root, "key"), "long-random-test-only-backup-passphrase", { mode: 0o600 });
  db = openDatabase(join(root, "data", "yourtask.db"));
  migrate(db);
});
afterEach(() => {
  if (db.open) db.close();
  if (oldGpgHome === undefined) delete process.env.GNUPGHOME;
  else process.env.GNUPGHOME = oldGpgHome;
  rmSync(root, { recursive: true, force: true });
});
const actor = { id: null, name: "Test admin" };
const service = () =>
  backupService(
    db,
    { destination: join(root, "off-host"), keyFile: join(root, "key"), offHost: true },
    join(root, "data", "yourtask.db"),
    join(root, "data", "attachments"),
  );

test("encrypted backup restores a consistent database, retention removes only expired matching files", async () => {
  const bytes = Buffer.from("restored attachment evidence");
  const ticketIds = writeTaiga(
    db,
    {
      people: [],
      relations: [],
      attachments: [],
      tickets: [
        {
          sourceKey: "backup-test",
          project: "General",
          ref: 1,
          legacyNumber: "General #1",
          aliases: [],
          spaceSlug: "production",
          typeKey: "task",
          title: "Backup evidence",
          description: "",
          statusName: "Backlog",
          tags: [],
          assigneeKeys: [],
          watcherKeys: [],
          createdAt: 1,
          updatedAt: 1,
          historyIncomplete: true,
          comments: [],
          history: [],
        },
      ],
    },
    () => {},
  );
  mkdirSync(join(root, "data", "attachments", "files", "ab"), { recursive: true });
  writeFileSync(join(root, "data", "attachments", "files", "ab", "abc123"), bytes);
  db.prepare(
    "INSERT INTO attachments(id,ticket_id,name,kind,mime,size,sha256,storage_key,created_at) VALUES('proof',?,'proof.txt','txt','text/plain',?,?, 'abc123',1)",
  ).run(ticketIds.get("backup-test"), bytes.length, createHash("sha256").update(bytes).digest("hex"));
  const backups = service();
  const old = join(
    root,
    "off-host",
    "yourtask-auto-2020-01-01T00-00-00.000Z-12345678-1234-1234-1234-123456789abc.tar.gpg",
  );
  writeFileSync(old, "expired");
  const { utimesSync } = await import("node:fs");
  utimesSync(old, new Date(0), new Date(0));
  writeFileSync(join(root, "off-host", "operator-kept.gpg"), "keep");
  expect(backups.state()).toMatchObject({ configured: true, enabled: true, retentionDays: 30 });
  expect(backups.run(actor).running).toBe(true);
  expect(() => backups.run(actor)).toThrow("already running");
  await backups.wait();
  expect(backups.state()).toMatchObject({ running: false, lastError: null });
  expect(backups.state().lastSuccessAt).toBeTruthy();
  const files = readdirSync(join(root, "off-host"));
  expect(files).toContain("operator-kept.gpg");
  expect(files).not.toContain(old.split("/").at(-1));
  const archive = files.find((name) => name.startsWith("yourtask-auto-"))!;
  const expectedTypes = db.prepare("SELECT count(*) n FROM ticket_types").get();
  const ticketKey = (
    db.prepare("SELECT key FROM tickets WHERE id=?").get(ticketIds.get("backup-test")) as { key: string }
  ).key;
  await backups.stop();
  db.close();
  // Only this fixture's disposable data is removed. The encrypted archive and key live separately.
  rmSync(join(root, "data"), { recursive: true });
  const started = performance.now();
  const restore = spawnSync(
    "bash",
    ["../../deploy/backup.sh", "restore", join(root, "off-host", archive), join(root, "restored"), join(root, "key")],
    { encoding: "utf8", timeout: 20_000 },
  );
  expect(restore.status, restore.stderr).toBe(0);
  const restored = new BetterSqlite3(join(root, "restored", "yourtask.db"), { readonly: true });
  expect(restored.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(restored.prepare("SELECT count(*) n FROM ticket_types").get()).toEqual(expectedTypes);
  expect(readFileSync(join(root, "restored", "attachments", "files", "ab", "abc123"))).toEqual(bytes);
  restored.close();
  const recovery = await createTestApp({
    databasePath: join(root, "restored", "yourtask.db"),
    attachmentsPath: join(root, "restored", "attachments"),
  });
  try {
    expect((await recovery.inject("/health")).json()).toMatchObject({ status: "ok", database: "ok" });
    const admin = (await signIn(recovery, { login: "admin" })).user;
    expect((await admin.request("GET", `/api/v1/tickets/${ticketKey}`)).json()).toMatchObject({
      title: "Backup evidence",
    });
    expect((await admin.request("GET", "/api/v1/attachments/proof")).rawPayload).toEqual(bytes);
    process.stdout.write(`YT-30 RESTORE ${Math.round(performance.now() - started)} ms through API verification\n`);
  } finally {
    await recovery.close();
  }
}, 30_000);

test("disabled scheduler persists, manual runs remain available, unsafe destinations are unconfigured", async () => {
  const backups = service();
  backups.patch({ enabled: false, hourUtc: 9, retentionDays: 45 }, actor);
  backups.tick(Date.parse("2026-11-29T10:00:00Z"));
  expect(backups.state()).toMatchObject({ enabled: false, running: false, lastRunAt: null, nextRunAt: null });
  expect(service().state()).toMatchObject({ hourUtc: 9, retentionDays: 45, enabled: false });
  expect(() => backups.patch({ retentionDays: 0 }, actor)).toThrow();
  expect(backups.run(actor).running).toBe(true);
  await backups.wait();
  expect(backups.state().lastError).toBeNull();
  backups.patch({ enabled: true }, actor);
  const scheduled = Date.parse("2026-11-29T10:00:00Z");
  backups.tick(scheduled);
  await backups.wait();
  expect(db.prepare("SELECT last_scheduled_day FROM backup_settings").get()).toEqual({
    last_scheduled_day: "2026-11-29",
  });
  const count = readdirSync(join(root, "off-host")).length;
  backups.tick(scheduled + 60_000);
  await backups.wait();
  expect(readdirSync(join(root, "off-host"))).toHaveLength(count);
  const unsafe = backupService(
    db,
    { destination: join(root, "data"), keyFile: join(root, "key"), offHost: true },
    join(root, "data", "yourtask.db"),
    join(root, "data", "attachments"),
  );
  expect(unsafe.state().configured).toBe(false);
  expect(() => unsafe.run(actor)).toThrow();
  await backups.stop();
  await unsafe.stop();
});

test("snapshot rejects missing attachment bytes instead of publishing an incomplete copy", async () => {
  const simple = new BetterSqlite3(":memory:");
  simple.exec(
    "CREATE TABLE attachments(storage_key TEXT,sha256 TEXT,size INTEGER); INSERT INTO attachments VALUES('missing','abc',1)",
  );
  simple.exec(readFileSync("drizzle/0044_maintenance.sql", "utf8"));
  const staging = join(root, "stage");
  mkdirSync(staging);
  await expect(stageBackup(simple, join(root, "attachments"), staging)).rejects.toThrow();
  expect(readdirSync(staging)).toContain("yourtask.db");
  simple.close();
});

test("settings require a second-factor superadmin and writes require CSRF", async () => {
  const app = await createTestApp();
  try {
    const member = (await signIn(app, { login: "anna" })).user;
    expect((await member.request("GET", "/api/v1/admin/backup")).statusCode).toBe(403);
    const admin = (await signIn(app, { login: "admin" })).user;
    expect((await admin.request("GET", "/api/v1/admin/backup")).json()).toMatchObject({
      configured: false,
      enabled: true,
    });
    expect((await admin.request("PATCH", "/api/v1/admin/backup", { enabled: false })).statusCode).toBe(403);
    expect(
      (await admin.request("PATCH", "/api/v1/admin/backup", { enabled: false, hourUtc: 5 }, await csrf(admin))).json(),
    ).toMatchObject({ enabled: false, hourUtc: 5 });
    expect((await admin.request("POST", "/api/v1/admin/backup/run", {}, await csrf(admin))).statusCode).toBe(503);
    expect(app.db.prepare("SELECT action FROM security_events WHERE action='backup.settings'").get()).toEqual({
      action: "backup.settings",
    });
  } finally {
    await app.close();
  }
});
