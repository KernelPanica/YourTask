import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { csrf, signIn, type Client } from "./helpers.js";
import { createRestartableTestFixture } from "./database-fixture.js";
import { maintenanceJob, maintenanceService, scheduleMaintenance } from "../src/maintenance.js";
import { backupService } from "../src/backup/service.js";
import { maintenanceHtml, maintenanceMessage } from "@yourworkspace/client/maintenance";

let app: FastifyInstance;
let admin: Client;
let member: Client;
let root: string;
let fixture: Awaited<ReturnType<typeof createRestartableTestFixture>>;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "yourtask-maintenance-"));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "off-host"));
  writeFileSync(join(root, "key"), "test-only-passphrase");
  fixture = await createRestartableTestFixture();
  app = await fixture.createApp({
    databasePath: join(root, "data", "task.db"),
    attachmentsPath: join(root, "data", "attachments"),
  });
  admin = (await signIn(app, { login: "admin" })).user;
  member = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await app?.close();
  } finally {
    await fixture?.close();
  }
  rmSync(root, { recursive: true, force: true });
});

test("full maintenance blocks product reads, downloads, delegated APIs and mutations; recovery and health remain usable", async () => {
  const headers = await csrf(admin);
  const paused = await admin.request("PATCH", "/api/v1/admin/maintenance", { enabled: true }, headers);
  expect(paused.statusCode, paused.body).toBe(200);
  expect(paused.json()).toMatchObject({ enabled: true, manual: true, backup: false, canManage: true });
  for (const user of [admin, member]) {
    for (const [method, url, input] of [
      ["GET", "/api/v1/spaces"],
      ["GET", "/api/v1/attachments/hidden/download"],
      ["GET", "/api/openapi.json"],
      ["GET", "/api/v1/events"],
      ["POST", "/api/v1/tickets", { title: "Blocked" }],
    ] as const) {
      const response = await user.request(method, url, input, headers);
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(503);
      expect(response.headers["x-yourtask-maintenance"]).toBe("true");
      expect(response.json()).toMatchObject({ code: "maintenance", detail: maintenanceMessage });
    }
  }
  const page = await app.inject("/tickets/AOS-1");
  expect(page.statusCode).toBe(503);
  expect(page.body).toBe(maintenanceHtml);
  expect((await app.inject("/health")).statusCode).toBe(200);
  expect((await admin.request("GET", "/api/v1/me")).statusCode).toBe(200);
  expect((await member.request("GET", "/api/v1/me")).statusCode).toBe(503);
  expect((await admin.request("GET", "/api/v1/admin/backup")).statusCode).toBe(200);
  expect((await app.inject("/api/v1/maintenance")).json()).toMatchObject({ enabled: true, canManage: false });
  expect((await admin.request("PATCH", "/api/v1/admin/maintenance", { enabled: false }, headers)).json()).toMatchObject(
    { enabled: false },
  );
  expect((await admin.request("GET", "/api/v1/spaces")).statusCode).toBe(200);
});

test("maintenance controls require MFA superadmin and CSRF; manual state persists across restart", async () => {
  expect(
    (await app.inject({ method: "PATCH", url: "/api/v1/admin/maintenance", payload: { enabled: true } })).statusCode,
  ).toBe(401);
  expect(
    (await member.request("PATCH", "/api/v1/admin/maintenance", { enabled: true }, await csrf(member))).statusCode,
  ).toBe(403);
  expect((await admin.request("PATCH", "/api/v1/admin/maintenance", { enabled: true })).statusCode).toBe(403);
  const headers = await csrf(admin);
  expect((await admin.request("PATCH", "/api/v1/admin/maintenance", { enabled: true }, headers)).statusCode).toBe(200);
  const config = { databasePath: join(root, "data", "task.db"), attachmentsPath: join(root, "data", "attachments") };
  await app.close();
  app = await fixture.createApp(config);
  expect((await app.inject("/api/v1/maintenance")).json()).toMatchObject({
    enabled: true,
    manual: true,
    backup: false,
  });
  const recovery = (await signIn(app, { login: "admin" })).user;
  expect(
    (await recovery.request("PATCH", "/api/v1/admin/maintenance", { enabled: false }, await csrf(recovery))).statusCode,
  ).toBe(200);
});

// This verifies failure of SQLite's native snapshot API; PostgreSQL snapshots use a separate process.
test.skipIf(Boolean(process.env.TEST_POSTGRES_SUITE_URL))(
  "background work drains before exclusive backup, new work is skipped, failure releases only the backup hold",
  async () => {
    const maintenance = await maintenanceService(app.db);
    let finish!: () => void;
    const working = maintenanceJob(
      app.db,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    if (app.db.dialect !== "sqlite") throw new Error("SQLite fixture required");
    const snapshot = vi.spyOn(app.db, "backup").mockRejectedValue(new Error("simulated disk failure"));
    const backups = await backupService(
      app.db,
      { destination: join(root, "off-host"), keyFile: join(root, "key"), offHost: true },
      join(root, "data", "task.db"),
      join(root, "data", "attachments"),
    );
    await backups.run();
    expect(await maintenance.state()).toMatchObject({ enabled: true, backup: true, manual: false });
    expect(await maintenance.enter()).toBeNull();
    const skipped = vi.fn();
    await maintenanceJob(app.db, skipped);
    expect(skipped).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    await maintenance.setManual(true, { id: null, name: "Test operator" });
    finish();
    await working;
    await backups.wait();
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(await backups.state()).toMatchObject({ running: false, lastError: "backup_failed" });
    expect(await maintenance.state()).toMatchObject({ enabled: true, manual: true, backup: false });
    await backups.stop();
  },
);

test("manual disable cannot release an automatic backup hold", async () => {
  const maintenance = await maintenanceService(app.db);
  const headers = await csrf(admin);
  const token = await maintenance.acquireBackup();
  try {
    const disabled = await admin.request("PATCH", "/api/v1/admin/maintenance", { enabled: false }, headers);
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).toMatchObject({ enabled: true, manual: false, backup: true });
    expect((await admin.request("GET", "/api/v1/spaces")).statusCode).toBe(503);
  } finally {
    await maintenance.releaseBackup(token);
  }
  expect((await maintenance.state()).enabled).toBe(false);
});

test("enabling maintenance closes an existing live event stream before drain completes", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const response = await fetch(address + "/api/v1/events", { headers: { cookie: admin.jar.header() } });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  try {
    expect((await reader.read()).done).toBe(false);
    const maintenance = await maintenanceService(app.db);
    await maintenance.setManual(true, { id: null, name: "Stream fixture" });
    await maintenance.drain(undefined, 2000);
    expect((await reader.read()).done).toBe(true);
  } finally {
    await reader.cancel();
  }
});

test("a peer process observes the same fence and backup waits for its admitted operation", async () => {
  const database = join(root, "data", "task.db");
  const peer = join(root, "peer.mjs");
  writeFileSync(
    peer,
    `
    import {openDatabase} from ${JSON.stringify(new URL("../src/db/index.ts", import.meta.url).href)};
    import {maintenanceService} from ${JSON.stringify(new URL("../src/maintenance.ts", import.meta.url).href)};
    const db = openDatabase(process.env.MAINTENANCE_TEST_DATABASE, process.env.MAINTENANCE_TEST_DATABASE_URL);
    const service = await maintenanceService(db);
    const leave = await service.enter();
    process.stdout.write(leave ? 'admitted' : 'blocked');
    process.stdin.once('data', async () => { await leave?.(); await db.close(); process.stdin.destroy(); });
  `,
  );
  const child = spawn("node", ["--conditions", "development", "--import", "tsx", peer], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, MAINTENANCE_TEST_DATABASE: database, MAINTENANCE_TEST_DATABASE_URL: fixture.databaseUrl },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const data = await new Promise<Buffer>((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Peer exited ${code}: ${stderr}`)));
    });
    expect(String(data)).toBe("admitted");
    const maintenance = await maintenanceService(app.db);
    const token = await maintenance.acquireBackup();
    let drained = false;
    const waiting = maintenance.drain().then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(drained).toBe(false);
    child.stdin.end("release");
    await waiting;
    await maintenance.releaseBackup(token);
    expect(drained).toBe(true);
  } finally {
    child.kill();
  }
});

test("event streams share one stalled maintenance poll and shutdown drains it", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const readers = [];
  for (let i = 0; i < 2; i++) {
    const response = await fetch(address + "/api/v1/events", { headers: { cookie: admin.jar.header() } });
    const reader = response.body!.getReader();
    await reader.read();
    readers.push(reader);
  }
  const service = await maintenanceService(app.db);
  let reject!: (error: Error) => void;
  const state = vi.spyOn(service, "state").mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(state).toHaveBeenCalledTimes(1);
    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(closed).toBe(false);
    reject(new Error("poll failure"));
    await closing;
    for (const reader of readers) expect((await reader.read()).done).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(state).toHaveBeenCalledTimes(1);
  } finally {
    state.mockRestore();
    for (const reader of readers) await reader.cancel();
  }
});

test("shutdown waits for a scheduled scan to release its admission and does not start queued work", async () => {
  let begin!: () => void, finish!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const barrier = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const onError = vi.fn();
  const task = vi.fn(async () => {
    begin();
    await barrier;
  });
  const run = scheduleMaintenance(app.db, 60000, task, onError);
  try {
    run.trigger();
    await started;
    run.trigger();
    let closed = false;
    const shutdown = run.stop().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    finish();
    await shutdown;
    run.trigger();
    expect(task).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    const row = await app.db.prepare("SELECT COUNT(*) AS n FROM maintenance_operations").get();
    expect(row).toEqual({ n: 0 });
  } finally {
    finish();
    await run.stop();
  }
});

test("changes during a scan schedule just one more run and errors do not stall the queue", async () => {
  let done!: () => void;
  const second = new Promise<void>((resolve) => {
    done = resolve;
  });
  const task = vi
    .fn(async () => {
      done();
    })
    .mockRejectedValueOnce(new Error("first scan failed"));
  const onError = vi.fn();
  const run = scheduleMaintenance(app.db, 60000, task, onError);
  try {
    run.trigger();
    run.trigger();
    run.trigger();
    await second;
  } finally {
    await run.stop();
  }
  expect(task).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledTimes(1);
});
