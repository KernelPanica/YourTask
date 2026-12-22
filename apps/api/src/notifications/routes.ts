import type { FastifyPluginAsync } from "fastify";
import { scheduleMaintenance } from "../maintenance.js";
import {
  NOTIFICATION_KINDS,
  type NotificationEmailPreferences,
  type NotificationSettingsInput,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, requireSuperadmin } from "../auth/sessions.js";
import { notifier, type TestChannel } from "./service.js";

const loose = { type: "object", additionalProperties: true } as const;
const emailProperties = {
  enabled: { type: "boolean" },
  mode: { type: "string", enum: ["batched", "morning"] },
  timeZone: { type: "string", minLength: 1, maxLength: 80 },
} as const;
const emailInput = {
  type: "object",
  additionalProperties: false,
  required: ["enabled", "mode", "timeZone"],
  properties: emailProperties,
} as const;
const settingsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "enabled"],
        properties: { kind: { type: "string", enum: NOTIFICATION_KINDS }, enabled: { type: "boolean" } },
      },
    },
    email: emailInput,
  },
} as const;
const settingsResponse = {
  ...settingsSchema,
  required: ["items", "email"],
  properties: {
    ...settingsSchema.properties,
    email: {
      ...emailInput,
      required: [...emailInput.required, "available"],
      properties: { ...emailProperties, available: { type: "boolean" } },
    },
  },
} as const;

/** Колокольчик и настройки видов в профиле (R-2.27; docs/adr/0024). Пакет на запрос — хуки в app.ts. */
export const notificationRoutes: FastifyPluginAsync<{
  db: Database;
  testChannel: TestChannel | null;
  retryMs: number;
  emailAvailable: boolean;
}> = async (app, { db, testChannel, retryMs, emailAvailable }) => {
  const service = notifier(db);
  const tags = ["notifications"];
  const readEmail = db.prepare("SELECT enabled, mode, timezone FROM notification_email_settings WHERE user_id = ?");
  const saveEmail = db.prepare(
    `INSERT INTO notification_email_settings (user_id, enabled, mode, timezone) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET enabled = excluded.enabled, mode = excluded.mode, timezone = excluded.timezone`,
  );
  const clearPendingEmail = db.prepare(
    "DELETE FROM event_queue WHERE channel = 'email' AND user_id = ? AND delivered_at IS NULL",
  );
  const resetEmailSchedule = db.prepare(
    `UPDATE event_queue SET next_attempt_at = NULL
     WHERE channel = 'email' AND user_id = ? AND delivered_at IS NULL AND attempts = 0 AND lease_until IS NULL`,
  );
  async function settings(userId: string) {
    const row = (await readEmail.get(userId)) as
      | { enabled: number; mode: NotificationEmailPreferences["mode"]; timezone: string }
      | undefined;
    return {
      items: await service.settings(userId),
      email: {
        enabled: Boolean(row?.enabled),
        mode: row?.mode ?? "batched",
        timeZone: row?.timezone ?? "UTC",
        available: emailAvailable,
      },
    };
  }
  const updateSettings = db.transaction(async (userId: string, { items, email }: NotificationSettingsInput) => {
    if (email) {
      let timeZone: string;
      try {
        timeZone = new Intl.DateTimeFormat("en", { timeZone: email.timeZone }).resolvedOptions().timeZone;
      } catch {
        throw new AppError(400, "validation_failed", "Use a valid IANA time zone, for example Europe/Moscow.");
      }
      if (/^[+-]/.test(timeZone)) {
        throw new AppError(400, "validation_failed", "Use a valid IANA time zone, for example Europe/Moscow.");
      }
      const previous = (await settings(userId)).email;
      await saveEmail.run(userId, Number(email.enabled), email.mode, timeZone);
      if (!email.enabled) await clearPendingEmail.run(userId);
      else if (email.mode !== previous.mode || timeZone !== previous.timeZone) await resetEmailSchedule.run(userId);
    }
    if (items) await service.saveSettings(userId, items);
    return await settings(userId);
  });

  // Канал, который не ответил, получит сообщение позже.
  const retries = scheduleMaintenance(
    db,
    retryMs,
    () => service.dispatch(),
    (error) => app.log.error({ err: error }, "Notification retry failed"),
  );
  app.addHook("onClose", retries.stop);

  app.get(
    "/api/v1/notifications",
    {
      schema: {
        tags,
        summary:
          "The bell, newest first. Tickets the reader cannot see come without key and title; " +
          "in show mode what the role cannot see is not shown at all",
        response: {
          200: {
            type: "object",
            required: ["items", "unread"],
            properties: { unread: { type: "integer" }, items: { type: "array", items: loose } },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const items = await service.list(auth.user.id, auth.user);
      return { items, unread: items.filter((item) => !item.read).length };
    },
  );

  app.post(
    "/api/v1/notifications/read",
    {
      schema: {
        tags,
        summary: "Mark notifications as read (all when ids are omitted)",
        body: {
          type: "object",
          additionalProperties: false,
          properties: { ids: { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } } },
        },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await service.markRead(requireAuth(request).user.id, (request.body as { ids?: string[] } | undefined)?.ids);
      return reply.status(204).send();
    },
  );

  app.get(
    "/api/v1/me/notification-settings",
    {
      schema: {
        tags,
        summary: "Get event and email delivery preferences for the signed-in user",
        response: { 200: settingsResponse, ...problemResponses },
      },
    },
    async (request) => await settings(requireAuth(request).user.id),
  );

  app.put(
    "/api/v1/me/notification-settings",
    {
      schema: {
        tags,
        summary: "Set event preferences and optionally change email delivery",
        body: settingsSchema,
        response: { 200: settingsResponse, ...problemResponses },
      },
    },
    async (request) => await updateSettings(requireAuth(request).user.id, request.body as NotificationSettingsInput),
  );

  // Демо и разработка: что получил тестовый адаптер очереди (те же сообщения, что колокольчик).
  if (testChannel) {
    // Сообщения всех получателей — только суперадмину и только вне production (канал есть лишь там).
    app.get("/api/v1/notifications/test-outbox", { schema: { hide: true } }, async (request) => {
      requireSuperadmin(request);
      return { items: testChannel.received.slice(-100).reverse() };
    });
  }
};
