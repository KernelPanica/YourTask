import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Database } from "./db/index.js";
import { requireSuperadmin, type Auth } from "./auth/sessions.js";
import { AppError } from "./errors.js";
import { recordSecurityEvent, type SecurityActor } from "./security/audit.js";
import { maintenanceHtml, maintenanceMessage } from "@yourworkspace/client/maintenance";

const services = new WeakMap<Database, ReturnType<typeof createMaintenance>>();
const localHost = hostname();
interface StateRow {
  manual: number;
  backup_token: string | null;
  backup_pid: number | null;
  backup_host: string | null;
}
function dead(pid: number, host: string) {
  if (host !== localHost) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
async function createMaintenance(db: Database) {
  const owner = randomUUID();
  const read = async () => (await db.prepare("SELECT * FROM maintenance_state WHERE id = 1").get()) as StateRow;
  // UPDATE takes the same row lock on SQLite and PostgreSQL. Admission and pause are atomic across processes.
  const locked = async <T>(task: () => T | Promise<T>): Promise<T> =>
    await db
      .transaction(async () => {
        await db.prepare("UPDATE maintenance_state SET manual = manual WHERE id = 1").run();
        return task();
      })
      .immediate();
  async function recoverDeadOwners() {
    await locked(async () => {
      const rows = (await db.prepare("SELECT id, owner_pid, owner_host FROM maintenance_operations").all()) as {
        id: string;
        owner_pid: number;
        owner_host: string;
      }[];
      for (const row of rows)
        if (dead(row.owner_pid, row.owner_host))
          await db.prepare("DELETE FROM maintenance_operations WHERE id = ?").run(row.id);
    });
  }
  await recoverDeadOwners();
  async function state() {
    const row = await read();
    return {
      enabled: Boolean(row.manual || row.backup_token),
      manual: Boolean(row.manual),
      backup: Boolean(row.backup_token),
      message: maintenanceMessage,
    };
  }
  async function enter(allowManual = false): Promise<(() => Promise<void>) | null> {
    const id = randomUUID();
    // Admission and registration must be one atomic operation. PostgreSQL readers
    // can share the fence row, while both manual and backup pauses take an
    // exclusive row lock. On SQLite the INSERT itself holds the write lock.
    const admitted = await db
      .prepare(
        `INSERT INTO maintenance_operations (id, owner, owner_pid, owner_host, started_at)
       SELECT ?, ?, ?, ?, ? FROM maintenance_state
       WHERE id = 1 AND (? = 1 OR manual = 0) AND backup_token IS NULL
       ${db.dialect === "postgres" ? "FOR SHARE" : ""}`,
      )
      .run(id, owner, process.pid, localHost, Date.now(), Number(allowManual));
    if (!admitted.changes) return null;
    let done = false;
    return async () => {
      if (!done) {
        await db.prepare("DELETE FROM maintenance_operations WHERE id = ?").run(id);
        done = true;
      }
    };
  }
  async function drain(signal?: AbortSignal, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      await recoverDeadOwners();
      if (!((await db.prepare("SELECT count(*) AS n FROM maintenance_operations").get()) as { n: number }).n) return;
      if (Date.now() >= deadline)
        throw new AppError(409, "conflict", "Maintenance could not drain active operations; retry after they finish");
      await delay(20, undefined, { signal });
    }
  }
  return {
    state,
    enter,
    drain,
    async setManual(enabled: boolean, actor: SecurityActor) {
      await locked(async () => {
        await db.prepare("UPDATE maintenance_state SET manual = ? WHERE id = 1").run(Number(enabled));
        await recordSecurityEvent(db, actor, "maintenance.settings", { enabled });
      });
      return await state();
    },
    async acquireBackup() {
      return await locked(async () => {
        if ((await read()).backup_token) throw new AppError(409, "conflict", "A backup is already running");
        const token = randomUUID();
        await db
          .prepare("UPDATE maintenance_state SET backup_token = ?, backup_pid = ?, backup_host = ? WHERE id = 1")
          .run(token, process.pid, localHost);
        return token;
      });
    },
    async releaseBackup(token: string) {
      await db
        .prepare(
          "UPDATE maintenance_state SET backup_token = NULL, backup_pid = NULL, backup_host = NULL WHERE id = 1 AND backup_token = ?",
        )
        .run(token);
    },
  };
}
export async function maintenanceService(db: Database) {
  let service = services.get(db);
  if (!service) {
    service = createMaintenance(db);
    services.set(db, service);
    void service.catch(() => {
      if (services.get(db) === service) services.delete(db);
    });
  }
  return service;
}
/** Includes asynchronous work in the shared drain fence; scheduled attempts during maintenance are skipped. */
export async function maintenanceJob<T>(db: Database, task: () => T | Promise<T>): Promise<T | undefined> {
  const leave = await (await maintenanceService(db)).enter();
  if (!leave) return;
  try {
    return await task();
  } finally {
    await leave();
  }
}

/** One run at a time. Coalesce changes during a scan and release the maintenance
 * admission before the owning service closes its database connection. */
export function scheduleMaintenance(
  db: Database,
  intervalMs: number,
  task: () => Promise<unknown>,
  onError: (error: unknown) => void,
) {
  let active: Promise<void> | undefined;
  let pending = false;
  let stopped = false;
  function trigger() {
    if (stopped) return;
    if (active) {
      pending = true;
      return;
    }
    active = maintenanceJob(db, task)
      .then(() => undefined, onError)
      .finally(() => {
        active = undefined;
        if (pending && !stopped) {
          pending = false;
          trigger();
        }
      });
  }
  const timer = setInterval(trigger, intervalMs);
  timer.unref();
  return {
    trigger,
    async stop() {
      stopped = true;
      clearInterval(timer);
      await active;
    },
  };
}

// One process-wide poll, regardless of the number of open event streams.
const streams = new Map<
  Database,
  { service: Awaited<ReturnType<typeof maintenanceService>>; close: Set<() => void> }
>();
let streamTimer: ReturnType<typeof setInterval> | undefined;
let streamCheck: Promise<void> | undefined;
function watchStream(db: Database, service: Awaited<ReturnType<typeof maintenanceService>>, close: () => void) {
  let group = streams.get(db);
  if (!group) {
    group = { service, close: new Set() };
    streams.set(db, group);
  }
  group.close.add(close);
  if (!streamTimer) {
    streamTimer = setInterval(() => {
      if (streamCheck) return;
      streamCheck = (async () => {
        for (const group of streams.values()) {
          let enabled = true;
          try {
            enabled = (await group.service.state()).enabled;
          } catch {
            /* Fail closed. */
          }
          if (enabled) for (const close of group.close) close();
        }
      })()
        .catch(() => {
          for (const group of streams.values()) for (const close of group.close) close();
        })
        .finally(() => {
          streamCheck = undefined;
        });
    }, 100);
    streamTimer.unref();
  }
  return () => {
    group.close.delete(close);
    if (!group.close.size) streams.delete(db);
    if (!streams.size && streamTimer) {
      clearInterval(streamTimer);
      streamTimer = undefined;
    }
  };
}

/** Install before registering any routes, including static files and delegated API routes. */
export async function installMaintenanceGate(
  app: FastifyInstance,
  db: Database,
  resolveAuth: (request: FastifyRequest) => Auth | null | Promise<Auth | null>,
) {
  const service = await maintenanceService(db);
  const releases = new WeakMap<FastifyRequest, () => Promise<void>>();
  const liveStreams = new Set<() => void>();
  const pendingReleases = new Set<Promise<void>>();
  app.addHook("preClose", async () => {
    for (const close of liveStreams) close();
    await streamCheck;
    await Promise.all(pendingReleases);
  });
  app.addHook("onRequest", async (request, reply) => {
    const path = new URL(request.url, "http://maintenance.invalid").pathname;
    const recovery =
      path === "/health" ||
      path === "/api/v1/maintenance" ||
      path === "/api/v1/admin/maintenance" ||
      path === "/api/v1/admin/backup" ||
      path === "/api/v1/admin/backup/run";
    if (recovery) return;
    const authFlow =
      path.startsWith("/api/v1/auth/") || path.startsWith("/dev/yourspace/") || path === "/dev/yourspace";
    // Login is needed to recover manual maintenance, but its writes must drain before a snapshot.
    const leave = await service.enter(authFlow);
    if (leave) {
      releases.set(request, leave);
      // Hijacked SSE responses do not run the usual onResponse hooks.
      if (path === "/api/v1/events") {
        const close = () => reply.raw.end();
        const unwatch = watchStream(db, service, close);
        liveStreams.add(close);
        let released!: () => void;
        const pending = new Promise<void>((resolve) => {
          released = resolve;
        });
        pendingReleases.add(pending);
        reply.raw.once("close", () => {
          unwatch();
          liveStreams.delete(close);
          void leave()
            .catch((error) => request.log.error({ err: error }, "Maintenance stream release failed"))
            .finally(() => {
              pendingReleases.delete(pending);
              released();
            });
          releases.delete(request);
        });
      }
      return;
    }
    reply.header("Cache-Control", "no-store").header("Retry-After", "5").header("X-YourTask-Maintenance", "true");
    // Load only the code needed for the recovery screen; these assets contain no workspace data.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (path.startsWith("/assets/") ||
        path === "/login" ||
        path === "/settings/backup" ||
        path === "/settings/maintenance")
    )
      return;
    request.auth = await resolveAuth(request);
    let admin = false;
    try {
      requireSuperadmin(request);
      admin = true;
    } catch {
      /* No product bypass for ordinary accounts. */
    }
    if (
      admin &&
      ((path === "/api/v1/me" && request.method === "GET") ||
        (path === "/" && (request.method === "GET" || request.method === "HEAD")))
    )
      return;
    if (!path.startsWith("/api/")) return reply.code(503).type("text/html; charset=utf-8").send(maintenanceHtml);
    return reply
      .code(503)
      .type("application/problem+json")
      .send(
        JSON.stringify({
          type: "https://yourtask.dev/errors/maintenance",
          title: "Maintenance",
          status: 503,
          code: "maintenance",
          detail: maintenanceMessage,
          requestId: request.id,
          instance: path,
        }),
      );
  });
  // Register this after product onResponse hooks so their buffered writes are included in the drain.
  return () =>
    app.addHook("onResponse", async (request) => {
      await releases.get(request)?.();
      releases.delete(request);
    });
}
export const maintenanceRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const service = await maintenanceService(db);
  const status = async (request: Parameters<typeof requireSuperadmin>[0]) => {
    let canManage = false;
    try {
      requireSuperadmin(request);
      canManage = true;
    } catch {
      /* Public status contains no product data. */
    }
    return { ...(await service.state()), canManage };
  };
  app.get(
    "/api/v1/maintenance",
    { schema: { tags: ["system"], security: [] } },
    async (request) => await status(request),
  );
  app.get("/api/v1/admin/maintenance", { schema: { tags: ["admin"] } }, async (request) => {
    requireSuperadmin(request);
    return await status(request);
  });
  app.patch(
    "/api/v1/admin/maintenance",
    {
      schema: {
        tags: ["admin"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled"],
          properties: { enabled: { type: "boolean" } },
        },
      },
    },
    async (request) => {
      const auth = requireSuperadmin(request);
      const enabled = (request.body as { enabled: boolean }).enabled;
      await service.setManual(enabled, auth.user);
      if (enabled) await service.drain();
      return await status(request);
    },
  );
};
