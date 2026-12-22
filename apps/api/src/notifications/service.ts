import { filterSeries, flatMapSeries, mapSeries } from "../db/series.js";
import { jsonEach } from "../db/product-sql.js";
import { canSeeOverload } from "../wip/audience.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  NOTIFICATION_KINDS,
  type AppNotification,
  type NotificationEntry,
  type NotificationKind,
  type NotificationSetting,
  type PersonRef,
} from "@yourtask/contracts";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService, type TicketAccess } from "../access/service.js";
import { changeBus } from "../events.js";

/**
 * Уведомления и очередь событий (R-2.27, R-2.20), docs/adr/0024.
 *
 * Событие → получатели (без автора, без отключивших этот вид, только кто видит тикет) → пакет запроса
 * (одно сообщение на получателя для массовой операции) → очередь: строка на каждый канал → канал доставляет.
 * Колокольчик — такой же канал, как будущие почта и Telegram; тестовый адаптер получает те же сообщения.
 */

/** Событие, как его сообщает предметная область. */
export interface NotifyEvent {
  kind: NotificationKind;
  actorId: string | null;
  recipients: readonly string[];
  entries: {
    ticketId: string;
    wipPersonId?: string;
    wipTeamId?: string;
    featureId?: string;
    childId?: string;
    from?: string | null;
    to?: string | null;
    excerpt?: string | null;
    commentId?: string | null;
  }[];
  batchId?: string | null;
  filterSubscriptionId?: string;
  liveKey?: string;
  bulkId?: string;
}

type StoredEntry = NotifyEvent["entries"][number] & {
  filterSubscriptionId?: string;
  kind?: NotificationKind;
};

/** Сообщение в очереди: уже на одного получателя, сгруппированное. */
export interface QueuedMessage {
  id: string;
  channel: string;
  userId: string;
  kind: NotificationKind;
  actorId: string | null;
  entries: StoredEntry[];
  batch: boolean;
  batchId: string | null;
  liveKey: string | null;
  createdAt: number;
}

/** Канал доставки. Новый канал (почта, Telegram) — ещё одна реализация, события не меняются. */
export interface Channel {
  readonly name: string;
  deliver(message: QueuedMessage): void | Promise<void>;
}

/** Тестовый адаптер очереди: запоминает всё, что получил (автотесты, демо). */
export class TestChannel implements Channel {
  readonly name = "test";
  readonly received: QueuedMessage[] = [];
  deliver(message: QueuedMessage) {
    this.received.push(message);
    if (this.received.length > 500) this.received.splice(0, this.received.length - 500);
  }
}

interface NotificationRow {
  id: string;
  user_id: string;
  kind: NotificationKind;
  actor_id: string | null;
  payload: string;
  created_at: number;
  updated_at: number | null;
  read_at: number | null;
  live_key: string | null;
}

/** Живые записи: смена статуса и комментарии одного тикета, пока не прочитаны, — одна запись. */
const LIVE_KINDS = new Set<NotificationKind>(["status_changed", "commented"]);
const MAX_ENTRIES = 50;
const pending = new AsyncLocalStorage<NotifyEvent[]>();
const bulkBatch = new AsyncLocalStorage<string>();
const instances = new WeakMap<Database, ReturnType<typeof create>>();

export function notifier(db: Database) {
  let instance = instances.get(db);
  if (!instance) {
    instance = create(db);
    instances.set(db, instance);
  }
  return instance;
}

export type Notifier = ReturnType<typeof notifier>;

function create(db: Database) {
  const access = accessService(db);
  const channels = new Map<string, Channel>();
  let emailEnabled = false;
  const drizzle = orm(db);

  const userRow = async (id: string) =>
    (await drizzle.select().from(users).where(eq(users.id, id)).get()) as UserRow | undefined;

  async function disabled(userId: string): Promise<Set<string>> {
    return new Set(
      (
        (await db.prepare("SELECT kind FROM notification_prefs WHERE user_id = ? AND enabled = 0").all(userId)) as {
          kind: string;
        }[]
      ).map((row) => row.kind),
    );
  }

  /** Получатели события: не автор, не отключивший вид, не деактивированный; только видимые им тикеты. */
  async function resolve(events: readonly NotifyEvent[]) {
    const byRecipient = new Map<string, NotifyEvent[]>();
    for (const event of events) {
      for (const id of new Set(event.recipients)) {
        if (!id || id === event.actorId) continue;
        const batch = byRecipient.get(id) ?? [];
        batch.push(event);
        byRecipient.set(id, batch);
      }
    }
    const result: { userId: string; event: NotifyEvent }[] = [];
    for (const [userId, batch] of byRecipient) {
      const user = await userRow(userId);
      if (!user || user.deactivatedAt !== null) continue;
      const off = await disabled(userId);
      const enabled = batch.filter((event) => !off.has(event.kind));
      if (!enabled.length) continue;
      // One permission pass per recipient, even when a bulk action emits
      // dozens of events for the same tickets.
      const ids = new Set(enabled.flatMap((event) => event.entries.map((e) => e.ticketId)));
      const accessById = await access.evaluateMany(user, [...ids]);
      for (const event of enabled) {
        const entries = event.entries.filter((e) => accessById.get(e.ticketId)?.level === "full");
        if (entries.length) result.push({ userId, event: { ...event, entries } });
      }
    }
    return result;
  }

  /** Массовая операция даёт одну запись на получателя, обычные события сохраняют группировку по виду. */
  async function flush(events: readonly NotifyEvent[], options: { dispatch?: boolean } = {}) {
    const groups = new Map<string, { userId: string; kind: NotificationKind; events: NotifyEvent[] }>();
    for (const item of await resolve(events)) {
      const { event } = item;
      const key = JSON.stringify([
        item.userId,
        event.bulkId ? ["bulk", event.bulkId] : ["kind", event.kind, event.kind === "overload" ? event.liveKey : null],
      ]);
      const group = groups.get(key) ?? { userId: item.userId, kind: event.kind, events: [] };
      group.events.push(item.event);
      groups.set(key, group);
    }
    if (!groups.size) return;
    const now = Date.now();
    const emailOptIn = emailEnabled
      ? db.prepare("SELECT 1 FROM notification_email_settings WHERE user_id = ? AND enabled = 1")
      : null;
    const insert = db.prepare(
      `INSERT INTO event_queue (id, channel, user_id, kind, payload, live_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const queued: string[] = [];
    await db.transaction(async () => {
      for (const group of groups.values()) {
        const entries = group.events
          .flatMap(({ entries, filterSubscriptionId, kind, bulkId }): StoredEntry[] =>
            entries.map((entry) => ({
              ...entry,
              ...(filterSubscriptionId ? { filterSubscriptionId } : {}),
              ...(bulkId ? { kind } : {}),
            })),
          )
          .slice(0, 500);
        const tickets = new Set(entries.map((entry) => entry.ticketId));
        const actors = new Set(group.events.map((event) => event.actorId));
        const bulkId = group.events[0]?.bulkId;
        const batch = Boolean(bulkId) || tickets.size > 1;
        const liveKey =
          !bulkId && group.events[0]?.liveKey
            ? group.events[0].liveKey
            : !batch && LIVE_KINDS.has(group.kind)
              ? `${group.kind}:${[...tickets][0]}`
              : null;
        const payload = {
          actorId: actors.size === 1 ? [...actors][0] : null,
          entries,
          batch,
          batchId: bulkId ?? group.events.find((event) => event.batchId)?.batchId ?? null,
        };
        const targets = [...channels.keys()];
        if (await emailOptIn?.get(group.userId)) targets.push("email");
        const encoded = JSON.stringify(payload);
        for (const channel of targets) {
          const id = randomUUID();
          await insert.run(id, channel, group.userId, group.kind, encoded, liveKey, now);
          if (channels.has(channel)) queued.push(id);
        }
      }
    })();
    if (options.dispatch !== false && queued.length) await dispatch(queued);
  }

  /** Доставка из очереди: синхронные каналы — сразу; ошибка канала — в очереди, повтор позже. */
  async function dispatch(queued?: readonly string[]) {
    if (!channels.size) return;
    const rows = (await db
      .prepare(
        `SELECT * FROM event_queue WHERE delivered_at IS NULL AND attempts < 10 AND channel IN (SELECT value FROM ${jsonEach(db)}(?))
         ${queued ? `AND id IN (SELECT value FROM ${jsonEach(db)}(?))` : ""}
         ORDER BY created_at LIMIT 500`,
      )
      .all(JSON.stringify([...channels.keys()]), ...(queued ? [JSON.stringify(queued)] : []))) as {
      id: string;
      channel: string;
      user_id: string;
      kind: NotificationKind;
      payload: string;
      live_key: string | null;
      created_at: number;
    }[];
    const done = db.prepare("UPDATE event_queue SET delivered_at = ?, attempts = attempts + 1 WHERE id = ?");
    const failed = db.prepare("UPDATE event_queue SET attempts = attempts + 1, last_error = ? WHERE id = ?");
    for (const row of rows) {
      const channel = channels.get(row.channel);
      if (!channel) continue;
      const payload = JSON.parse(row.payload) as {
        actorId: string | null;
        entries: StoredEntry[];
        batch: boolean;
        batchId: string | null;
      };
      const message: QueuedMessage = {
        id: row.id,
        channel: row.channel,
        userId: row.user_id,
        kind: row.kind,
        actorId: payload.actorId,
        entries: payload.entries,
        batch: payload.batch,
        batchId: payload.batchId,
        liveKey: row.live_key,
        createdAt: row.created_at,
      };
      const fail = async (error: unknown) =>
        await failed.run(String(error instanceof Error ? error.message : error), row.id);
      try {
        await channel.deliver(message);
        await done.run(Date.now(), row.id);
      } catch (error) {
        await fail(error);
      }
    }
  }

  /** Колокольчик — канал очереди: живая запись обновляется на месте, остальное — новой записью. */
  const bell: Channel = {
    name: "bell",
    async deliver(message) {
      const now = Date.now();
      const live = message.liveKey
        ? ((await db
            .prepare(
              "SELECT * FROM notifications WHERE user_id = ? AND live_key = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 1",
            )
            .get(message.userId, message.liveKey)) as NotificationRow | undefined)
        : undefined;
      if (live) {
        const old = JSON.parse(live.payload) as { entries?: StoredEntry[] };
        const entries = (
          message.kind === "overload" ? message.entries : [...(old.entries ?? []), ...message.entries]
        ).slice(-MAX_ENTRIES);
        await db
          .prepare("UPDATE notifications SET payload = ?, actor_id = ?, updated_at = ? WHERE id = ?")
          .run(JSON.stringify({ entries, batch: false, batchId: null, live: true }), message.actorId, now, live.id);
      } else {
        await db
          .prepare(
            `INSERT INTO notifications (id, user_id, kind, actor_id, payload, created_at, updated_at, live_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            message.userId,
            message.kind,
            message.actorId,
            JSON.stringify({ entries: message.entries, batch: message.batch, batchId: message.batchId, live: false }),
            now,
            now,
            message.liveKey,
          );
      }
      // Живой колокольчик и всплывающее уведомление: событие без содержимого, клиент перечитывает через API.
      changeBus(db).emit("notifications", { userId: message.userId });
    },
  };
  channels.set(bell.name, bell);

  async function settings(userId: string): Promise<NotificationSetting[]> {
    const off = await disabled(userId);
    return NOTIFICATION_KINDS.map((kind) => ({ kind, enabled: !off.has(kind) }));
  }

  const personRef = async (id: string | null): Promise<PersonRef | null> => {
    if (!id) return null;
    const row = (await db.prepare("SELECT id, name, email, deactivated_at FROM users WHERE id = ?").get(id)) as
      | { id: string; name: string; email: string | null; deactivated_at: number | null }
      | undefined;
    return row ? { id: row.id, name: row.name, email: row.email, deactivated: row.deactivated_at !== null } : null;
  };

  async function project(rows: NotificationRow[], viewer: UserRow): Promise<AppNotification[]> {
    const parsed = await mapSeries(rows, async (row) => {
      const payload = JSON.parse(row.payload) as {
        entries?: StoredEntry[];
        tickets?: { key: string; title: string }[];
        batch?: boolean;
        batchId?: string | null;
        live?: boolean;
      };
      // Старые записи корзины (YT-14) хранили ключи и названия — находим тикеты по ключу.
      const entries =
        payload.entries ??
        (await flatMapSeries(payload.tickets ?? [], async (ticket): Promise<StoredEntry[]> => {
          const found = (await db.prepare("SELECT id FROM tickets WHERE key = ?").get(ticket.key)) as
            | { id: string }
            | undefined;
          return found ? [{ ticketId: found.id }] : [];
        }));
      return { row, payload, entries };
    });
    const ids = [
      ...new Set(
        parsed.flatMap((item) =>
          item.entries.flatMap(({ ticketId, featureId, childId }) =>
            [ticketId, featureId, childId].filter((id): id is string => Boolean(id)),
          ),
        ),
      ),
    ];
    const accs = await access.evaluateMany(viewer, ids);
    const info = new Map(
      (
        (await db
          .prepare(
            `SELECT t.id, t.key, t.title, t.purged_at FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value`,
          )
          .all(JSON.stringify(ids))) as { id: string; key: string; title: string; purged_at: number | null }[]
      ).map((item) => [item.id, item]),
    );
    const level = (id: string): TicketAccess["level"] =>
      info.get(id)?.purged_at ? "none" : (accs.get(id)?.level ?? "none");
    const result: AppNotification[] = [];
    for (const { row, payload, entries } of parsed) {
      const shown = (
        await filterSeries(
          entries,
          async (entry) =>
            row.kind !== "overload" || (await canSeeOverload(db, viewer, entry.wipPersonId, entry.wipTeamId)),
        )
      ).map((entry): NotificationEntry => {
        const seen = level(entry.ticketId);
        const ticket = info.get(entry.ticketId);
        const open = seen === "full";
        const feature =
          open && entry.featureId && level(entry.featureId) !== "none" ? info.get(entry.featureId) : undefined;
        const child = open && entry.childId && level(entry.childId) !== "none" ? info.get(entry.childId) : undefined;
        return {
          ticket: {
            id: entry.ticketId,
            key: seen === "none" ? null : (ticket?.key ?? null),
            title: seen === "none" ? null : (ticket?.title ?? null),
            available: seen !== "none",
          },
          ...(feature ? { feature: { id: feature.id, key: feature.key, title: feature.title, available: true } } : {}),
          ...(child ? { child: { id: child.id, key: child.key, title: child.title, available: true } } : {}),
          ...(open && entry.kind ? { kind: entry.kind } : {}),
          from: open ? (entry.from ?? null) : null,
          to: open ? (entry.to ?? null) : null,
          excerpt: open ? (entry.excerpt ?? null) : null,
          commentId: open ? (entry.commentId ?? null) : null,
        };
      });
      if (!shown.length) continue;
      const tickets = [...new Map(shown.map((entry) => [entry.ticket.id, entry.ticket])).values()];
      result.push({
        id: row.id,
        kind: row.kind,
        actor: await personRef(row.actor_id),
        tickets,
        entries: shown,
        batch: Boolean(payload.batch) || tickets.length > 1,
        live: Boolean(row.live_key),
        batchId: payload.batchId ?? null,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at ?? row.created_at).toISOString(),
        read: row.read_at !== null,
      });
    }
    return result;
  }

  return {
    channels,
    register(channel: Channel) {
      channels.set(channel.name, channel);
    },
    enableEmailQueue() {
      emailEnabled = true;
    },
    dispatch,

    /** Событие предметной области. Внутри запроса копится до ответа (пакет), вне запроса — сразу. */
    async publish(event: NotifyEvent) {
      if (!event.entries.length || !event.recipients.length) return;
      const bulkId = bulkBatch.getStore();
      if (bulkId) event = { ...event, bulkId };
      const buffer = pending.getStore();
      if (buffer) buffer.push(event);
      else await flush([event]);
    },

    batch<T>(run: () => T): T {
      return bulkBatch.run(randomUUID(), run);
    },

    /** Пакет на время запроса: события отправляются после удачного ответа; при ошибке — отбрасываются. */
    scope<T>(run: () => T) {
      return pending.run([], run);
    },
    /** Начать пакет запроса: всё, что опубликуют обработчики, попадёт в buffer. */
    enter<T>(buffer: NotifyEvent[], next: () => T): T {
      return pending.run(buffer, next);
    },
    flush,

    /**
     * Уведомления текущего пользователя с проверкой доступа к исходным карточкам.
     * Недоступный тикет отображается без ключа и названия.
     */
    async list(recipientId: string, viewer: UserRow): Promise<AppNotification[]> {
      const rows = (await db
        .prepare(
          "SELECT * FROM notifications WHERE user_id = ? ORDER BY coalesce(updated_at, created_at) DESC LIMIT 100",
        )
        .all(recipientId)) as NotificationRow[];
      return await project(rows, viewer);
    },

    /**
     * Latest snapshots changed after a recipient-private revision. Scan raw rows before
     * projecting current ACLs so filtering cannot stall a client's cursor.
     */
    async listChanges(recipientId: string, viewer: UserRow, after: number, limit: number) {
      return await db.transaction(async () => {
        const current =
          (
            (await db.prepare("SELECT revision FROM notification_feed_counters WHERE user_id = ?").get(recipientId)) as
              | { revision: number }
              | undefined
          )?.revision ?? 0;
        const changes = (await db
          .prepare(
            `SELECT n.*, f.revision FROM notification_feed_state f
             JOIN notifications n ON n.id = f.notification_id AND n.user_id = f.user_id
             WHERE f.user_id = ? AND f.revision > ? ORDER BY f.revision LIMIT ?`,
          )
          .all(recipientId, after, limit + 1)) as (NotificationRow & { revision: number })[];
        const hasMore = changes.length > limit;
        const page = changes.slice(0, limit);
        return {
          items: await project(page, viewer),
          revision: hasMore ? page[page.length - 1]!.revision : Math.max(after, current),
          hasMore,
        };
      })();
    },

    async markRead(recipientId: string, ids?: readonly string[]) {
      if (ids?.length) {
        await db
          .prepare(
            `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (SELECT value FROM ${jsonEach(db)}(?))`,
          )
          .run(Date.now(), recipientId, JSON.stringify(ids));
      } else {
        await db
          .prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL")
          .run(Date.now(), recipientId);
      }
    },

    settings,

    async saveSettings(userId: string, list: readonly NotificationSetting[]) {
      const upsert = db.prepare(
        `INSERT INTO notification_prefs (user_id, kind, enabled) VALUES (?, ?, ?)
         ON CONFLICT (user_id, kind) DO UPDATE SET enabled = excluded.enabled`,
      );
      await db.transaction(async () => {
        for (const item of list) {
          if ((NOTIFICATION_KINDS as readonly string[]).includes(item.kind)) {
            await upsert.run(userId, item.kind, item.enabled ? 1 : 0);
          }
        }
      })();
      return await settings(userId);
    },
  };
}

/** Отрывок комментария для уведомления: без разметки, до 160 символов. */
export function excerptOf(markdown: string) {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}
