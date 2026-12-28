import type { FieldValue, PersonRef } from "./index.js";

/**
 * Уведомления (R-2.27), docs/adr/0024. Колокольчик и почта используют общую очередь событий.
 */
export const NOTIFICATION_KINDS = [
  "package_changed",
  "overload",
  "assigned",
  "mentioned",
  "status_changed",
  "status_action_required",
  "requirements_changed",
  "bug_reported",
  "rework_required",
  "rework_ready",
  "shared_status_changed",
  "shared_dates_changed",
  "shared_child_added",
  "absence_created",
  "absence_changed",
  "commented",
  "team_ticket_trashed",
  "filter_matched",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Тикет в уведомлении глазами читателя: недоступный — без ключа и названия (R-2.17, R-2.20). */
export interface NotificationTicket {
  id: string;
  key: string | null;
  title: string | null;
  available: boolean;
}

/** Одно событие внутри уведомления: смена статуса «откуда → куда», отрывок комментария. */
export interface NotificationEntry {
  /** Вид события, если оно входит в пакет массовой правки. */
  kind?: NotificationKind;
  ticket: NotificationTicket;
  feature?: NotificationTicket;
  child?: NotificationTicket;
  from: string | null;
  to: string | null;
  /** Отрывок комментария; только если читателю открыто содержимое тикета. */
  excerpt: string | null;
  commentId: string | null;
}

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  actor: PersonRef | null;
  /** Уникальные тикеты уведомления (для ссылок и счётчика). */
  tickets: NotificationTicket[];
  entries: NotificationEntry[];
  /** Пакет: одно сообщение на массовую операцию (R-2.27). */
  batch: boolean;
  /** Живая запись: обновляется на месте, пока не прочитана. */
  live: boolean;
  batchId: string | null;
  createdAt: string;
  updatedAt: string;
  read: boolean;
}

export const BOT_NOTIFICATION_SCOPE = "notifications:read";

export interface BotNotificationCredential {
  token: string;
  scope: typeof BOT_NOTIFICATION_SCOPE;
  expiresAt: string;
}

export interface BotNotificationPage {
  /** Stable YourSpace OIDC subject associated with the presented credential. */
  subject: string;
  items: AppNotification[];
  nextCursor: string;
  hasMore: boolean;
}

export interface NotificationSetting {
  kind: NotificationKind;
  enabled: boolean;
}

export interface NotificationEmailPreferences {
  enabled: boolean;
  mode: "batched" | "morning";
  timeZone: string;
}

export interface NotificationSettingsResponse {
  items: NotificationSetting[];
  email: NotificationEmailPreferences & { available: boolean };
}

export interface NotificationSettingsInput {
  items?: NotificationSetting[];
  email?: NotificationEmailPreferences;
}

/** Массовая правка (R-3.1: атомарно): статус по имени — у каждого типа свой id статуса. */
export interface BulkEditInput {
  keys: string[];
  /** Expected versions keyed by canonical ticket key; missing entries are rejected when supplied. */
  versions?: Record<string, number>;
  /** Custom field values applied using the same validation and rights as an individual edit. */
  values?: Record<string, FieldValue>;
  status?: string;
  outcome?: string;
  priority?: "highest" | "high" | "normal" | "low" | "lowest";
  assigneeIds?: string[];
  watcherIds?: string[];
}
