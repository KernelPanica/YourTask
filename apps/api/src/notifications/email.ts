import { filterSeries } from "../db/series.js";
import { canSeeOverload } from "../wip/audience.js";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import { visibleSql } from "../directory/common.js";
import { requireVisibleSpace } from "../spaces/service.js";
import type { QueuedMessage } from "./service.js";
import { leaseExpiresAt, retryAvailableAt } from "@yourworkspace/service/queue-timing";

const maxAttempts = 10;
const leaseDuration = 120_000;

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  messageId: string;
}
export interface EmailTransport {
  send(message: EmailMessage): Promise<void>;
}
export interface EmailWorkerOptions {
  transport: EmailTransport;
  from: string;
  publicUrl: string;
  clock?: () => number;
  batchMs?: number;
}
interface EmailSettings {
  enabled: number;
  mode: string;
  timezone: string;
  morning_hour: number;
}
interface QueueRow {
  id: string;
  user_id: string;
  kind: string;
  payload: string;
  created_at: number;
  attempts: number;
  next_attempt_at: number | null;
  lease_until: number | null;
}

export function validEmail(address: string): boolean {
  return (
    address.length <= 254 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(address)
  );
}

/** Next local morning strictly after the event, including DST transitions. */
export function nextMorning(after: number, timezone: string, hour: number): number {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  // Advance to the next local hour, recalculating its offset after every DST boundary.
  let time = Math.floor(after / 60_000) * 60_000 + 60_000;
  while (time <= after + 49 * 3_600_000) {
    const parts = formatter.formatToParts(time);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (Number(parts.find((p) => p.type === "hour")?.value) === hour && minute === 0) return time;
    time += (minute === 0 ? 60 : 60 - minute) * 60_000;
  }
  throw new Error("Invalid morning schedule");
}

/** Durable email-only consumer. Generic notifier dispatch must never consume this channel. */
export function createEmailWorker(db: Database, options: EmailWorkerOptions) {
  if (!validEmail(options.from)) throw new Error("Invalid notification sender");
  const base = new URL(options.publicUrl);
  const localHttp = base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if ((base.protocol !== "https:" && !localHttp) || base.username || base.password)
    throw new Error("Notification public URL must use HTTPS");
  const clock = options.clock ?? Date.now;
  const access = accessService(db);
  let running: Promise<void> | undefined;
  let stopped = false;
  const settings = async (userId: string) =>
    (await db.prepare("SELECT * FROM notification_email_settings WHERE user_id = ?").get(userId)) as
      | EmailSettings
      | undefined;
  const finish = async (rows: QueueRow[], now: number) => {
    await db.transaction(async () => {
      for (const row of rows)
        await db
          .prepare(
            `UPDATE event_queue SET delivered_at = ?, lease_until = NULL, last_error = NULL
          WHERE id = ? AND delivered_at IS NULL AND attempts = ? AND lease_until > ?`,
          )
          .run(now, row.id, row.attempts, now);
    })();
  };
  async function process() {
    const now = clock();
    await db
      .prepare(
        `UPDATE event_queue SET lease_until = NULL, last_error = ?
      WHERE channel = 'email' AND delivered_at IS NULL AND attempts >= ? AND lease_until <= ?`,
      )
      .run("Email retries exhausted", maxAttempts, now);
    // Schedule bounded new work separately: a large future morning digest cannot hide ready mail.
    const unscheduled = (await db
      .prepare(
        `SELECT * FROM event_queue WHERE channel = 'email' AND delivered_at IS NULL
      AND attempts < ? AND next_attempt_at IS NULL AND (lease_until IS NULL OR lease_until <= ?)
      ORDER BY created_at, id LIMIT 1000`,
      )
      .all(maxAttempts, now)) as QueueRow[];
    const scheduleCache = new Map<string, number>();
    for (const row of unscheduled) {
      const pref = await settings(row.user_id);
      if (!pref?.enabled) {
        await db
          .prepare(
            `UPDATE event_queue SET delivered_at = ?, lease_until = NULL, last_error = NULL
          WHERE id = ? AND delivered_at IS NULL AND attempts = ? AND next_attempt_at IS NULL
          AND (lease_until IS NULL OR lease_until <= ?)`,
          )
          .run(now, row.id, row.attempts, now);
        continue;
      }
      const key = `${Math.floor(row.created_at / 60_000)}:${pref.timezone}:${pref.morning_hour}`;
      let due = row.created_at + (options.batchMs ?? 15 * 60_000);
      if (pref.mode === "morning") {
        due = scheduleCache.get(key) ?? nextMorning(row.created_at, pref.timezone, pref.morning_hour);
        scheduleCache.set(key, due);
      }
      await db
        .prepare("UPDATE event_queue SET next_attempt_at = ? WHERE id = ? AND next_attempt_at IS NULL")
        .run(due, row.id);
    }
    const rows = (await db
      .prepare(
        `SELECT * FROM event_queue WHERE channel = 'email' AND delivered_at IS NULL
      AND attempts < ? AND next_attempt_at <= ? AND (lease_until IS NULL OR lease_until <= ?)
      ORDER BY next_attempt_at, created_at, id LIMIT 1000`,
      )
      .all(maxAttempts, now, now)) as QueueRow[];
    const groups = new Map<string, QueueRow[]>();
    for (const row of rows) {
      const group = groups.get(row.user_id) ?? [];
      group.push(row);
      groups.set(row.user_id, group);
    }
    // Once a recipient's batching window closes, include subsequent events in that same window.
    for (const [userId, group] of groups) {
      if ((await settings(userId))?.mode !== "batched") continue;
      const recent = (await db
        .prepare(
          `SELECT * FROM event_queue WHERE channel = 'email' AND user_id = ?
        AND delivered_at IS NULL AND attempts = 0 AND created_at <= ?
        AND (lease_until IS NULL OR lease_until <= ?) ORDER BY created_at, id LIMIT 1000`,
        )
        .all(userId, now, now)) as QueueRow[];
      const known = new Set(group.map((row) => row.id));
      group.push(...recent.filter((row) => !known.has(row.id)));
    }
    for (const [userId, group] of groups) {
      if (stopped) return;
      // Claim synchronously before awaiting transport so another worker cannot send the same rows.
      const claimed = await db.transaction(async () => {
        const claim = db.prepare(
          `UPDATE event_queue SET lease_until = ?, attempts = attempts + 1
           WHERE id = ? AND delivered_at IS NULL AND attempts = ? AND attempts < ?
           AND (lease_until IS NULL OR lease_until <= ?)`,
        );
        const claimTime = clock();
        const expires = leaseExpiresAt(claimTime, leaseDuration);
        return (
          await filterSeries(
            group,
            async (row) => (await claim.run(expires, row.id, row.attempts, maxAttempts, claimTime)).changes === 1,
          )
        ).map((row) => ({ ...row, attempts: row.attempts + 1 }));
      })();
      if (!claimed.length) continue;
      try {
        const pref = await settings(userId);
        const user = await orm(db).select().from(users).where(eq(users.id, userId)).get();
        if (!pref?.enabled || !user || user.deactivatedAt !== null || !user.email || !validEmail(user.email)) {
          await finish(claimed, clock());
          continue;
        }
        const lines: string[] = [];
        const disabled = new Set(
          (
            (await db.prepare("SELECT kind FROM notification_prefs WHERE user_id = ? AND enabled = 0").all(userId)) as {
              kind: string;
            }[]
          ).map(({ kind }) => kind),
        );
        for (const row of claimed) {
          const payload = JSON.parse(row.payload) as {
            entries: QueuedMessage["entries"];
            filterSubscriptionId?: string;
          };
          const entries = payload.entries;
          const visible = await access.evaluateMany(
            user,
            entries.map((entry) => entry.ticketId),
          );
          const sections = new Map<string, Set<string>>();
          for (const entry of entries) {
            const kind = entry.kind ?? row.kind;
            if (disabled.has(kind) || visible.get(entry.ticketId)?.level !== "full") continue;
            if (kind === "overload" && !(await canSeeOverload(db, user, entry.wipPersonId, entry.wipTeamId))) continue;
            const ticket = (await db
              .prepare("SELECT key, title FROM tickets WHERE id = ? AND purged_at IS NULL")
              .get(entry.ticketId)) as { key: string; title: string } | undefined;
            if (!ticket) continue;
            const subscriptionId = entry.filterSubscriptionId ?? payload.filterSubscriptionId;
            if (kind === "filter_matched" && !subscriptionId) continue;
            if (subscriptionId && !(await subscriptionAvailable(db, subscriptionId, user))) continue;
            const url = new URL(`/tickets/${encodeURIComponent(ticket.key)}`, base).href;
            const section = sections.get(kind) ?? new Set<string>();
            section.add(`${ticket.key} — ${ticket.title}\n${url}`);
            sections.set(kind, section);
          }
          for (const [kind, section] of sections)
            lines.push(`${kindLabel(kind, user.locale)}\n${[...section].join("\n\n")}`);
        }
        if (lines.length) {
          const digest = createHash("sha256")
            .update(
              claimed
                .map((row) => row.id)
                .sort()
                .join(":"),
            )
            .digest("hex");
          await options.transport.send({
            from: options.from,
            to: user.email,
            subject: user.locale === "en" ? "YourTask notifications" : "Уведомления YourTask",
            text: lines.join("\n\n"),
            messageId: `<${digest}@${options.from.slice(options.from.lastIndexOf("@") + 1).toLowerCase()}>`,
          });
        }
        await finish(claimed, clock());
      } catch {
        // Deliberately omit transport diagnostics: some transports echo recipients or credentials.
        const failedAt = clock();
        await db.transaction(async () => {
          for (const row of claimed)
            await db
              .prepare(
                `UPDATE event_queue SET lease_until = NULL, next_attempt_at = ?, last_error = ?
               WHERE id = ? AND delivered_at IS NULL AND attempts = ? AND lease_until > ?`,
              )
              .run(
                retryAvailableAt(failedAt, Math.min(3_600_000, 60_000 * 2 ** (row.attempts - 1))),
                "Email delivery failed",
                row.id,
                row.attempts,
                failedAt,
              );
        })();
      }
    }
  }
  return {
    run(): Promise<void> {
      if (stopped) return Promise.resolve();
      if (!running)
        running = process().finally(() => {
          running = undefined;
        });
      return running;
    },
    async close() {
      stopped = true;
      await running;
    },
  };
}

function kindLabel(kind: string, locale: string): string {
  const labels: Record<string, [string, string]> = {
    overload: ["Work overload", "Перегруз"],
    assigned: ["Assignment", "Назначение"],
    mentioned: ["Mention", "Упоминание"],
    package_changed: ["Reviewed package applied", "Выполнен согласованный пакет"],
    status_changed: ["Status changed", "Изменение статуса"],
    commented: ["New comments", "Новые комментарии"],
    status_action_required: ["Action required", "Требуется действие"],
    requirements_changed: ["Requirements changed", "Изменение требований"],
    bug_reported: ["Bug reported", "Новая ошибка"],
    rework_required: ["Rework required", "Требуется доработка"],
    rework_ready: ["Rework ready", "Доработка готова"],
    shared_status_changed: ["Shared work status changed", "Статус общей работы изменён"],
    shared_dates_changed: ["Shared work dates changed", "Сроки общей работы изменены"],
    shared_child_added: ["Shared work added", "Добавлена часть общей работы"],
    absence_created: ["Absence created", "Добавлено отсутствие"],
    absence_changed: ["Absence changed", "Изменено отсутствие"],
    team_ticket_trashed: ["Team ticket deleted", "Тикет команды удалён"],
    filter_matched: ["New matches in your saved selection", "Новые тикеты в сохранённой выборке"],
  };
  return labels[kind]?.[locale === "en" ? 0 : 1] ?? (locale === "en" ? "Notification" : "Уведомление");
}

async function subscriptionAvailable(db: Database, subscriptionId: string, user: UserRow): Promise<boolean> {
  const row = (await db
    .prepare(
      `SELECT f.shared, f.space_id, f.owner_id FROM filter_subscriptions s
    JOIN saved_filters f ON f.id = s.filter_id WHERE s.id = ? AND s.user_id = ?
    AND ${visibleSql(user, "f.is_test")} AND s.query_snapshot = f.query
    AND s.space_id_snapshot IS NOT DISTINCT FROM f.space_id`,
    )
    .get(subscriptionId, user.id)) as { shared: number; space_id: string | null; owner_id: string } | undefined;
  if (!row) return false;
  if (!row.shared || !row.space_id) return row.owner_id === user.id;
  try {
    await requireVisibleSpace(db, user, row.space_id);
    return true;
  } catch {
    return false;
  }
}
