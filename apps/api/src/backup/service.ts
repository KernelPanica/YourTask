import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { constants, createWriteStream, lstatSync, readdirSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { mkdir, open, realpath, writeFile } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isPostgresDatabase } from "../db/capabilities.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { recordSecurityEvent, type SecurityActor } from "../security/audit.js";
import { maintenanceService } from "../maintenance.js";
import { withBackupStage } from "@yourworkspace/service/backup-stage";

export interface BackupConfig {
  destination: string;
  keyFile: string;
  offHost: boolean;
}
export interface BackupSettings {
  enabled: boolean;
  hourUtc: number;
  retentionDays: number;
}
interface Row {
  enabled: number;
  hour_utc: number;
  retention_days: number;
  last_run_at: number | null;
  last_success_at: number | null;
  last_error: string | null;
  running_since: number | null;
  last_scheduled_day: string | null;
}
export interface BackupState extends BackupSettings {
  configured: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  nextRunAt: string | null;
  destinationLabel: string | null;
}
const iso = (value: number | null) => (value === null ? null : new Date(value).toISOString());
const within = (root: string, path: string) => {
  const tail = relative(root, path);
  return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`);
};
const script = fileURLToPath(new URL("../../../../deploy/backup.sh", import.meta.url));
const systemActor = { id: null, name: "Backup scheduler" };

/** Copy SQLite and attachment bytes only after the caller has acquired and drained maintenance. */
async function stageSnapshot(db: Database, attachmentsPath: string, staging: string, signal?: AbortSignal) {
  const database = join(staging, "yourtask.db");
  if (db.dialect !== "sqlite") throw new Error("SQLite backup requires an integrated database");
  await db.backup(database, {
    progress() {
      signal?.throwIfAborted();
      return 128;
    },
  });
  const { default: BetterSqlite3 } = await import("better-sqlite3");
  const snapshot = new BetterSqlite3(database);
  try {
    // A restored service starts with an idle runner, independently of the original execution.
    if (snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backup_settings'").get())
      snapshot.prepare("UPDATE backup_settings SET running_since = NULL WHERE id = 1").run();
    if (snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance_state'").get()) {
      snapshot
        .prepare("UPDATE maintenance_state SET backup_token = NULL, backup_pid = NULL, backup_host = NULL WHERE id = 1")
        .run();
      snapshot.prepare("DELETE FROM maintenance_operations").run();
    }
    const rows = snapshot.prepare("SELECT storage_key, sha256, size FROM attachments").all() as {
      storage_key: string;
      sha256: string;
      size: number;
    }[];
    for (const row of rows) {
      signal?.throwIfAborted();
      if (!/^[a-zA-Z0-9-]+$/.test(row.storage_key)) throw new Error("Invalid attachment storage key");
      const source = join(attachmentsPath, "files", row.storage_key.slice(0, 2), row.storage_key);
      if (!within(await realpath(attachmentsPath), await realpath(source))) throw new Error("Invalid attachment path");
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (!(await handle.stat()).isFile()) throw new Error("Invalid attachment file");
        const target = join(staging, "attachments", "files", row.storage_key.slice(0, 2), row.storage_key);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        const hash = createHash("sha256");
        let size = 0;
        const verify = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            size += chunk.length;
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        await pipeline(
          handle.createReadStream({ autoClose: false }),
          verify,
          createWriteStream(target, { flags: "wx", mode: 0o600 }),
          { signal },
        );
        if (size !== row.size || hash.digest("hex") !== row.sha256) throw new Error("Attachment integrity mismatch");
      } finally {
        await handle.close();
      }
    }
    await writeFile(
      join(staging, "backup-manifest.json"),
      JSON.stringify({
        version: 1,
        createdAt: new Date().toISOString(),
        database: "yourtask.db",
        attachments: rows.length,
      }),
      { mode: 0o600 },
    );
  } finally {
    snapshot.close();
  }
}

/** Direct staging is also a live backup entrypoint and must fence all application processes. */
export async function stageBackup(db: Database, attachmentsPath: string, staging: string, signal?: AbortSignal) {
  const maintenance = await maintenanceService(db);
  const token = await maintenance.acquireBackup();
  try {
    await maintenance.drain(signal);
    await stageSnapshot(db, attachmentsPath, staging, signal);
  } finally {
    await maintenance.releaseBackup(token);
  }
}

export async function backupService(
  db: Database,
  config: BackupConfig,
  databasePath: string,
  attachmentsPath: string,
  databaseUrl?: string,
) {
  const maintenance = await maintenanceService(db);
  let active: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let scheduledTick: Promise<void> | undefined;
  const row = async () => (await db.prepare("SELECT * FROM backup_settings WHERE id = 1").get()) as Row;
  const configured = () => {
    try {
      if (!config.destination || !config.keyFile || !config.offHost || databasePath === ":memory:") return false;
      const destination = realpathSync(config.destination),
        key = realpathSync(config.keyFile);
      const dataRoot = isPostgresDatabase(db)
        ? realpathSync(dirname(databasePath))
        : dirname(realpathSync(databasePath));
      return (
        statSync(destination).isDirectory() &&
        statSync(key).isFile() &&
        statSync(key).size > 0 &&
        !within(dataRoot, destination) &&
        !within(resolve(attachmentsPath), destination) &&
        !within(dataRoot, key) &&
        !within(resolve(attachmentsPath), key) &&
        !within(destination, key)
      );
    } catch {
      return false;
    }
  };
  async function state(now = Date.now()): Promise<BackupState> {
    const saved = await row();
    const ready = configured();
    let nextRunAt: string | null = null;
    if (saved.enabled && ready) {
      const date = new Date(now);
      date.setUTCHours(saved.hour_utc, 0, 0, 0);
      if (date.getTime() <= now || saved.last_scheduled_day === date.toISOString().slice(0, 10))
        date.setUTCDate(date.getUTCDate() + 1);
      nextRunAt = date.toISOString();
    }
    return {
      enabled: saved.enabled === 1,
      hourUtc: saved.hour_utc,
      retentionDays: saved.retention_days,
      configured: ready,
      running: saved.running_since !== null,
      lastRunAt: iso(saved.last_run_at),
      lastSuccessAt: iso(saved.last_success_at),
      lastError: saved.last_error,
      nextRunAt,
      destinationLabel: config.destination ? basename(resolve(config.destination)) : null,
    };
  }
  async function patch(input: Partial<BackupSettings>, actor: SecurityActor) {
    if (
      (input.enabled !== undefined && typeof input.enabled !== "boolean") ||
      (input.hourUtc !== undefined && (!Number.isInteger(input.hourUtc) || input.hourUtc < 0 || input.hourUtc > 23)) ||
      (input.retentionDays !== undefined &&
        (!Number.isInteger(input.retentionDays) || input.retentionDays < 1 || input.retentionDays > 365))
    )
      throw new AppError(400, "validation_failed", "Invalid backup schedule");
    await db.transaction(async () => {
      await db
        .prepare(
          "UPDATE backup_settings SET enabled = coalesce(?, enabled), hour_utc = coalesce(?, hour_utc), retention_days = coalesce(?, retention_days) WHERE id = 1",
        )
        .run(
          input.enabled === undefined ? null : Number(input.enabled),
          input.hourUtc ?? null,
          input.retentionDays ?? null,
        );
      await recordSecurityEvent(db, actor, "backup.settings", { ...input });
    })();
    return await state();
  }
  async function execute(actor: SecurityActor, token: string) {
    try {
      if (stopped) throw new Error("Backup runner stopped");
      const name = await withBackupStage(join(tmpdir(), "yourtask-backup-"), async (staging) => {
        controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4 * 60 * 60_000)]);
        await maintenance.drain(signal);
        let snapshot = staging;
        if (isPostgresDatabase(db)) {
          if (!databaseUrl) throw new Error("PostgreSQL backup requires the configured connection");
          snapshot = join(staging, "snapshot");
          const helper = fileURLToPath(new URL("../../../../tools/database-postgres/snapshot.mjs", import.meta.url));
          await new Promise<void>((accept, reject) => {
            const child = spawn(process.execPath, [helper, "stage", attachmentsPath, snapshot], {
              env: { ...process.env, YOURTASK_SNAPSHOT_URL: databaseUrl, YOURTASK_MAINTENANCE_TOKEN: token },
              stdio: ["ignore", "ignore", "pipe"],
              detached: true,
            });
            let diagnostic = "";
            child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
              if (diagnostic.length < 512) diagnostic = (diagnostic + chunk).slice(0, 512);
            });
            const stop = () => {
              if (child.pid) {
                try {
                  process.kill(-child.pid, "SIGTERM");
                } catch {
                  /* Already stopped. */
                }
              }
            };
            signal.addEventListener("abort", stop, { once: true });
            if (signal.aborted) stop();
            child.once("error", reject);
            child.once("close", (code) => {
              signal.removeEventListener("abort", stop);
              if (code === 0) accept();
              else {
                const clean = diagnostic.trim();
                reject(
                  new Error(
                    /^Unsupported PostgreSQL backup connection option: (?:[A-Za-z0-9_.?-]{1,96}|\(empty\))$/.test(clean)
                      ? clean
                      : "PostgreSQL snapshot failed",
                  ),
                );
              }
            });
          });
        } else {
          await stageSnapshot(db, attachmentsPath, staging, signal);
        }
        const name = `yourtask-auto-${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.tar.gpg`;
        const target = join(realpathSync(config.destination), name);
        await new Promise<void>((accept, reject) => {
          const child = spawn("bash", [script, "backup", snapshot, target, realpathSync(config.keyFile)], {
            stdio: "ignore",
            signal,
            detached: true,
          });
          const stopChildren = () => {
            if (child.pid) {
              try {
                process.kill(-child.pid, "SIGTERM");
              } catch {
                /* The group may already have exited. */
              }
            }
          };
          signal.addEventListener("abort", stopChildren, { once: true });
          child.once("error", reject);
          child.once("close", (code) => {
            signal.removeEventListener("abort", stopChildren);
            if (code === 0) accept();
            else reject(new Error("Backup command failed"));
          });
        });
        return name;
      });
      const cutoff = Date.now() - (await row()).retention_days * 86_400_000;
      for (const file of readdirSync(config.destination)) {
        if (!/^yourtask-auto-\d{4}-\d{2}-\d{2}T[\d.-]+Z-[a-f0-9-]{36}\.tar\.gpg$/.test(file)) continue;
        const path = join(config.destination, file);
        const info = lstatSync(path);
        if (info.isFile() && info.mtimeMs < cutoff) unlinkSync(path);
      }
      await db
        .prepare("UPDATE backup_settings SET last_success_at = ?, last_error = NULL WHERE id = 1")
        .run(Date.now());
      await recordSecurityEvent(db, actor, "backup.completed", { archive: name });
    } catch (error) {
      const safeOption =
        error instanceof Error &&
        /^Unsupported PostgreSQL backup connection option: (?:[A-Za-z0-9_.?-]{1,96}|\(empty\))$/.test(error.message)
          ? error.message
          : null;
      await db
        .prepare("UPDATE backup_settings SET last_error = ? WHERE id = 1")
        .run(stopped ? "backup_interrupted" : (safeOption ?? "backup_failed"));
      await recordSecurityEvent(db, actor, "backup.failed", { reason: stopped ? "shutdown" : "operation_failed" });
    } finally {
      try {
        await db.prepare("UPDATE backup_settings SET running_since = NULL WHERE id = 1").run();
      } finally {
        await maintenance.releaseBackup(token);
        controller = undefined;
      }
    }
  }
  async function run(actor: SecurityActor = systemActor, scheduledDay?: string) {
    if (stopped) throw new AppError(503, "integration_unavailable", "Backup runner is stopping");
    if (!configured())
      throw new AppError(
        503,
        "integration_unavailable",
        "Configure off-host destination and encryption key on the server",
      );
    const now = Date.now();
    let token: string;
    await db
      .transaction(async () => {
        const claim = await db
          .prepare(
            "UPDATE backup_settings SET running_since = ?, last_run_at = ?, last_error = NULL, last_scheduled_day = coalesce(?, last_scheduled_day) WHERE id = 1 AND running_since IS NULL",
          )
          .run(now, now, scheduledDay ?? null);
        if (!claim.changes) throw new AppError(409, "conflict", "A backup is already running");
        token = await maintenance.acquireBackup();
        await recordSecurityEvent(db, actor, "backup.started", { scheduled: scheduledDay !== undefined });
      })
      .immediate();
    active = Promise.resolve()
      .then(() => execute(actor, token))
      .catch(() => undefined)
      .finally(() => {
        active = undefined;
      });
    return await state();
  }
  async function tick(now = Date.now()) {
    const saved = await row(),
      date = new Date(now),
      day = date.toISOString().slice(0, 10);
    // A crashed runner cannot hold the scheduler beyond its maximum execution window.
    if (saved.running_since !== null && now - saved.running_since > 4 * 60 * 60_000 && !active)
      await db
        .prepare("UPDATE backup_settings SET running_since = NULL, last_error = 'backup_interrupted' WHERE id = 1")
        .run();
    if (
      !stopped &&
      saved.enabled &&
      saved.running_since === null &&
      date.getUTCHours() >= saved.hour_utc &&
      saved.last_scheduled_day !== day &&
      configured()
    )
      await run(systemActor, day);
  }
  return {
    state,
    patch,
    run,
    tick,
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => {
        if (scheduledTick) return;
        scheduledTick = tick()
          .catch(() => {
            /* Persisted state is checked on the next tick. */
          })
          .finally(() => {
            scheduledTick = undefined;
          });
      }, 60_000);
      timer.unref();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await scheduledTick;
      controller?.abort();
      await active;
    },
    async wait() {
      await active;
    },
  };
}
