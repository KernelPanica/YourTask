import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { migrate, openDatabase } from "../src/db/index.js";
import { operationMonitor } from "../src/ops/monitor.js";
import { createTestApp, csrf, signIn } from "./helpers.js";

test("detects a stalled event queue and notifies the administrator of low disk space without repeating every poll", async () => {
  const db = openDatabase(":memory:");
  await migrate(db);
  try {
    const now = Date.parse("2026-11-29T12:00:00Z");
    await db.prepare("INSERT INTO users (id,name,created_at,updated_at) VALUES ('ops-test','Ops',1,1)").run();
    await db
      .prepare(
        "INSERT INTO event_queue (id,channel,user_id,kind,payload,created_at) VALUES ('queue-test','test','ops-test','test','{}',?)",
      )
      .run(now - 360_000);
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const monitor = operationMonitor({
      db,
      paths: { database: "/private/test/path" },
      webhook: new URL("https://ops.example.test/notify"),
      readDisk: async () => ({ blocks: 1200, bavail: 10, bsize: 4096 }),
      request,
    });
    for (let error = 0; error < 5; error++) monitor.record("server", now);
    const sample = await monitor.sample(now);
    expect(sample.issues).toEqual(["server-errors", "event-queue", "disk-low"]);
    await monitor.notify(sample);
    await monitor.notify(await monitor.sample(now + 60_000));
    expect(request).toHaveBeenCalledTimes(1);
    const body = String(request.mock.calls[0]?.[1]?.body);
    expect(JSON.parse(body)).toMatchObject({
      service: "YourTask",
      issues: ["server-errors", "event-queue", "disk-low"],
    });
    expect(body).not.toContain("/private/test/path");
  } finally {
    await db.close();
  }
});

test("a scheduled email is only considered stalled after its delivery time", async () => {
  const db = openDatabase(":memory:");
  await migrate(db);
  try {
    const now = Date.parse("2026-11-29T08:00:00Z");
    const due = now + 3_600_000;
    await db.prepare("INSERT INTO users (id,name,created_at,updated_at) VALUES ('ops-mail','Ops',1,1)").run();
    await db
      .prepare(
        `INSERT INTO event_queue (id,channel,user_id,kind,payload,created_at,next_attempt_at)
       VALUES ('mail-test','email','ops-mail','assigned','{}',?,?)`,
      )
      .run(now - 3_600_000, due);
    const monitor = operationMonitor({ db, paths: {} });
    const future = await monitor.sample(now);
    expect(future.queue).toEqual({ pending: 1, failed: 0, oldestSeconds: 0 });
    expect(future.issues).not.toContain("event-queue");
    expect((await monitor.sample(due + 360_000)).issues).toContain("event-queue");
  } finally {
    await db.close();
  }
});

test("monitor counts only undelivered jobs that exhausted their attempts", async () => {
  const app = await createTestApp();
  try {
    const now = Date.now();
    await app.db.prepare("INSERT INTO users (id,name,created_at,updated_at) VALUES ('ops-count','Ops',1,1)").run();
    const insert = app.db.prepare(
      "INSERT INTO event_queue (id,channel,user_id,kind,payload,created_at,attempts,delivered_at) VALUES (?,'test','ops-count','test','{}',?,?,?)",
    );
    await insert.run("ops-ready", now, 9, null);
    await insert.run("ops-exhausted", now, 10, null);
    await insert.run("ops-delivered", now, 10, now);
    const sample = await operationMonitor({ db: app.db, paths: {} }).sample(now);
    expect(sample.queue).toEqual({ pending: 2, failed: 1, oldestSeconds: 0 });
    expect(sample.issues).not.toContain("database");
  } finally {
    await app.close();
  }
});

test("only a superadmin can read monitoring state; space export audits and streams attachment bytes", async () => {
  const attachmentsPath = await mkdtemp(join(tmpdir(), "yourtask-export-"));
  const app = await createTestApp({ attachmentsPath });
  try {
    const admin = (await signIn(app, { login: "admin" })).user;
    const member = (await signIn(app, { login: "anna" })).user;
    expect((await member.request("GET", "/api/v1/admin/operations")).statusCode).toBe(403);
    expect((await admin.request("GET", "/api/v1/admin/operations")).statusCode).toBe(200);
    const adminCsrf = await csrf(admin);
    for (let error = 0; error < 10; error++)
      expect(
        (await admin.request("POST", "/api/v1/client-errors", { message: "Fixture client error" }, adminCsrf))
          .statusCode,
      ).toBe(204);
    expect((await admin.request("GET", "/api/v1/admin/operations")).json().errors.client).toBe(10);
    const route = "/api/v1/spaces/space-production/export";
    expect((await member.request("GET", route)).statusCode).toBe(403);
    const created = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Portable export fixture", typeId: "type-task", spaceId: "space-production" },
      adminCsrf,
    );
    expect(created.statusCode, created.body).toBe(201);
    const ticket = created.json();
    const file = Buffer.from("portable bytes");
    const storage = "b0300000-0000-0000-0000-000000000001";
    await mkdir(join(attachmentsPath, "files", "b0"), { recursive: true });
    await writeFile(join(attachmentsPath, "files", "b0", storage), file);
    await app.db
      .prepare(
        `INSERT INTO attachments (id,ticket_id,name,kind,mime,size,sha256,storage_key,created_at)
      VALUES ('file-test',?,'fixture.txt','txt','text/plain',?,?,?,1)`,
      )
      .run(ticket.id, file.length, createHash("sha256").update(file).digest("hex"), storage);
    const response = await admin.request("GET", route);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["content-type"]).toContain("application/x-ndjson");
    const records = response.body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records[0]).toMatchObject({ record: "space", version: 1 });
    expect(records).toContainEqual({
      record: "attachmentChunk",
      id: "file-test",
      sequence: 0,
      data: file.toString("base64"),
    });
    expect(records.at(-1)).toMatchObject({ record: "end", complete: true, tickets: 1 });
    expect(response.body).not.toContain(storage);
    expect(await app.db.prepare("SELECT 1 FROM security_events WHERE action = 'export.space'").get()).toBeTruthy();
  } finally {
    await app.close();
    await rm(attachmentsPath, { force: true, recursive: true });
  }
});
