import { statfs } from "node:fs/promises";
import { dirname } from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { maintenanceJob } from "../maintenance.js";
import { requireSuperadmin } from "../auth/sessions.js";
import type { Database } from "../db/index.js";

export type MonitorIssue =
  | "database"
  | "server-errors"
  | "client-errors"
  | "event-queue"
  | "disk-low"
  | "disk-check"
  | "backup-stale";

export interface MonitorSnapshot {
  checkedAt: string;
  issues: MonitorIssue[];
  errors: { server: number; client: number };
  queue: { pending: number; failed: number; oldestSeconds: number };
  disk: { volume: string; freeBytes: number; freePercent: number }[];
}

interface MonitorOptions {
  db: Database;
  paths: Record<string, string>;
  webhook?: URL;
  intervalMs?: number;
  readDisk?: (path: string) => Promise<{ blocks: number; bavail: number; bsize: number }>;
  request?: typeof fetch;
  backupStale?: () => boolean | Promise<boolean>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function monitorWebhook(value?: string) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("YOURTASK_OPS_WEBHOOK must be an HTTPS URL without embedded credentials");
  return url;
}

export function operationMonitor(options: MonitorOptions) {
  const readDisk =
    options.readDisk ??
    (async (path: string) => {
      try {
        return await statfs(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return statfs(dirname(path));
      }
    });
  const request = options.request ?? fetch;
  const minuteCounts = new Map<number, MonitorSnapshot["errors"]>();
  const deliveries = new Map<MonitorIssue, number>();

  return {
    record(kind: keyof MonitorSnapshot["errors"], now = Date.now()) {
      const minute = Math.floor(now / MINUTE);
      const bucket = minuteCounts.get(minute) ?? { server: 0, client: 0 };
      bucket[kind]++;
      minuteCounts.set(minute, bucket);
    },

    async sample(now = Date.now()): Promise<MonitorSnapshot> {
      const errors = { server: 0, client: 0 };
      for (const [minute, count] of minuteCounts) {
        if (minute < Math.floor(now / MINUTE) - 4) minuteCounts.delete(minute);
        else {
          errors.server += count.server;
          errors.client += count.client;
        }
      }
      const issues: MonitorIssue[] = [];
      if (errors.server >= 5) issues.push("server-errors");
      if (errors.client >= 10) issues.push("client-errors");
      let queue = { pending: 0, failed: 0, oldestSeconds: 0 };
      try {
        const counts = (await options.db
          .prepare(
            `SELECT count(*) AS pending, count(CASE WHEN attempts >= 10 THEN 1 END) AS failed,
                    min(CASE WHEN channel = 'email' THEN coalesce(next_attempt_at, created_at)
                             ELSE created_at END) AS oldest
             FROM event_queue WHERE delivered_at IS NULL`,
          )
          .get()) as { pending: number; failed: number; oldest: number | null };
        queue = {
          pending: counts.pending,
          failed: counts.failed,
          oldestSeconds: counts.oldest === null ? 0 : Math.max(0, Math.floor((now - counts.oldest) / 1000)),
        };
        if (queue.failed > 0 || queue.oldestSeconds > 300) issues.push("event-queue");
        if (await options.backupStale?.()) issues.push("backup-stale");
      } catch {
        issues.push("database");
      }
      const disk: MonitorSnapshot["disk"] = [];
      for (const [volume, path] of Object.entries(options.paths)) {
        try {
          const info = await readDisk(path);
          if (!info.blocks) throw new Error("Disk statistics unavailable");
          disk.push({ volume, freeBytes: info.bavail * info.bsize, freePercent: (info.bavail / info.blocks) * 100 });
        } catch {
          if (!issues.includes("disk-check")) issues.push("disk-check");
        }
      }
      if (disk.some((entry) => entry.freePercent < 10 || entry.freeBytes < 1024 ** 3)) issues.push("disk-low");
      return { checkedAt: new Date(now).toISOString(), errors, queue, disk, issues };
    },

    async notify(snapshot: MonitorSnapshot): Promise<void> {
      const now = Date.parse(snapshot.checkedAt);
      for (const issue of deliveries.keys()) {
        if (!snapshot.issues.includes(issue)) deliveries.delete(issue);
      }
      if (!options.webhook) return;
      const due = snapshot.issues.filter((issue) => now - (deliveries.get(issue) ?? -Infinity) >= HOUR);
      if (!due.length) return;
      const response = await request(options.webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service: "YourTask", ...snapshot, issues: due }),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Operations webhook did not accept alert");
      for (const issue of due) deliveries.set(issue, now);
    },
  };
}

export const monitorRoutes: FastifyPluginAsync<MonitorOptions & { enabled: boolean }> = async (app, options) => {
  const monitor = operationMonitor(options);
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode >= 500) monitor.record("server");
    if (request.auth && reply.statusCode < 400 && request.routeOptions.url === "/api/v1/client-errors")
      monitor.record("client");
  });
  app.get(
    "/api/v1/admin/operations",
    { schema: { tags: ["system"], summary: "Operations signals (superadmin)" } },
    async (request) => {
      requireSuperadmin(request);
      return { ...(await monitor.sample()), webhookConfigured: options.webhook !== undefined };
    },
  );
  if (!options.enabled) return;
  let active: Promise<void> | undefined;
  let latest = "";
  const sample = () => {
    if (active) return;
    active = maintenanceJob(options.db, async () => {
      const snapshot = await monitor.sample();
      const current = snapshot.issues.join(",");
      if (current !== latest) {
        latest = current;
        if (current)
          app.log.warn({ issues: snapshot.issues, queue: snapshot.queue, disk: snapshot.disk }, "Operations alert");
        else app.log.info("Operations signals recovered");
      }
      await monitor.notify(snapshot);
    })
      .catch(() => app.log.error("Operations check or alert delivery failed"))
      .finally(() => {
        active = undefined;
      });
  };
  const timer = setInterval(sample, options.intervalMs ?? MINUTE);
  timer.unref();
  app.addHook("onReady", async () => sample());
  app.addHook("preClose", async () => {
    clearInterval(timer);
    await active;
  });
};

export function dataVolumes(database: string, attachments: string) {
  return { database: dirname(database), attachments };
}
