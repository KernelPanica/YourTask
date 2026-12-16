import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Database } from "./db/index.js";
import { requireSuperadmin, type Auth } from "./auth/sessions.js";
import { AppError } from "./errors.js";
import { recordSecurityEvent, type SecurityActor } from "./security/audit.js";
import { maintenanceHtml, maintenanceMessage } from "./sdk-maintenance.js";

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
function createMaintenance(db: Database) {
  const owner = randomUUID();
  const read = () => db.prepare("SELECT * FROM maintenance_state WHERE id = 1").get() as StateRow;
  // UPDATE takes the same row lock on SQLite and PostgreSQL. Admission and pause are atomic across processes.
  const locked = <T>(task: () => T): T =>
    db
      .transaction(() => {
        db.prepare("UPDATE maintenance_state SET manual = manual WHERE id = 1").run();
        return task();
      })
      .immediate();
  function recoverDeadOwners() {
    locked(() => {
      const rows = db.prepare("SELECT id, owner_pid, owner_host FROM maintenance_operations").all() as {
        id: string;
        owner_pid: number;
        owner_host: string;
      }[];
      for (const row of rows)
        if (dead(row.owner_pid, row.owner_host))
          db.prepare("DELETE FROM maintenance_operations WHERE id = ?").run(row.id);
    });
  }
  recoverDeadOwners();
  function state() {
    const row = read();
    return {
      enabled: Boolean(row.manual || row.backup_token),
      manual: Boolean(row.manual),
      backup: Boolean(row.backup_token),
      message: maintenanceMessage,
    };
  }
  function enter(allowManual = false): (() => void) | null {
    return locked(() => {
      const row = read();
      if ((!allowManual && row.manual) || row.backup_token) return null;
      const id = randomUUID();
      db.prepare(
        "INSERT INTO maintenance_operations (id, owner, owner_pid, owner_host, started_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, owner, process.pid, localHost, Date.now());
      let done = false;
      return () => {
        if (!done) {
          db.prepare("DELETE FROM maintenance_operations WHERE id = ?").run(id);
          done = true;
        }
      };
    });
  }
  async function drain(signal?: AbortSignal, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      recoverDeadOwners();
      if (!(db.prepare("SELECT count(*) AS n FROM maintenance_operations").get() as { n: number }).n) return;
      if (Date.now() >= deadline)
        throw new AppError(409, "conflict", "Maintenance could not drain active operations; retry after they finish");
      await delay(20, undefined, { signal });
    }
  }
  return {
    state,
    enter,
    drain,
    setManual(enabled: boolean, actor: SecurityActor) {
      locked(() => {
        db.prepare("UPDATE maintenance_state SET manual = ? WHERE id = 1").run(Number(enabled));
        recordSecurityEvent(db, actor, "maintenance.settings", { enabled });
      });
      return state();
    },
    acquireBackup() {
      return locked(() => {
        if (read().backup_token) throw new AppError(409, "conflict", "A backup is already running");
        const token = randomUUID();
        db.prepare("UPDATE maintenance_state SET backup_token = ?, backup_pid = ?, backup_host = ? WHERE id = 1").run(
          token,
          process.pid,
          localHost,
        );
        return token;
      });
    },
    releaseBackup(token: string) {
      db.prepare(
        "UPDATE maintenance_state SET backup_token = NULL, backup_pid = NULL, backup_host = NULL WHERE id = 1 AND backup_token = ?",
      ).run(token);
    },
  };
}
export function maintenanceService(db: Database) {
  let service = services.get(db);
  if (!service) {
    service = createMaintenance(db);
    services.set(db, service);
  }
  return service;
}
/** Includes asynchronous work in the shared drain fence; scheduled attempts during maintenance are skipped. */
export async function maintenanceJob<T>(db: Database, task: () => T | Promise<T>): Promise<T | undefined> {
  const leave = maintenanceService(db).enter();
  if (!leave) return;
  try {
    return await task();
  } finally {
    leave();
  }
}

/** Install before registering any routes, including static files and delegated API routes. */
export function installMaintenanceGate(
  app: FastifyInstance,
  db: Database,
  resolveAuth: (request: FastifyRequest) => Auth | null,
) {
  const service = maintenanceService(db);
  const releases = new WeakMap<FastifyRequest, () => void>();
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
    const leave = service.enter(authFlow);
    if (leave) {
      releases.set(request, leave);
      // Hijacked SSE responses do not run the usual onResponse hooks.
      if (path === "/api/v1/events") {
        const timer = setInterval(() => {
          if (service.state().enabled) reply.raw.end();
        }, 100);
        timer.unref();
        reply.raw.once("close", () => {
          clearInterval(timer);
          leave();
          releases.delete(request);
        });
      }
      return;
    }
    reply.header("Cache-Control", "no-store").header("Retry-After", "5").header("X-YourTask-Maintenance", "true");
    // Load only the code needed for the recovery screen; these assets contain no workspace data.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (path.startsWith("/assets/") || path === "/login" || path === "/settings/backup")
    )
      return;
    request.auth = resolveAuth(request);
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
      releases.get(request)?.();
      releases.delete(request);
    });
}
export const maintenanceRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const service = maintenanceService(db);
  const status = (request: Parameters<typeof requireSuperadmin>[0]) => {
    let canManage = false;
    try {
      requireSuperadmin(request);
      canManage = true;
    } catch {
      /* Public status contains no product data. */
    }
    return { ...service.state(), canManage };
  };
  app.get("/api/v1/maintenance", { schema: { tags: ["system"], security: [] } }, async (request) => status(request));
  app.get("/api/v1/admin/maintenance", { schema: { tags: ["admin"] } }, async (request) => {
    requireSuperadmin(request);
    return status(request);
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
      service.setManual(enabled, auth.realUser);
      if (enabled) await service.drain();
      return status(request);
    },
  );
};
