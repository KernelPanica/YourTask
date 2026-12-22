import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Locale, User } from "@yourtask/contracts";
import type { Orm } from "../db/index.js";
import { identityBindings, users } from "../db/schema.js";
import type { Identity } from "../auth/provider.js";
import type { UserRow } from "../auth/sessions.js";

export function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    locale: row.locale,
    animationsEnabled: row.animationsEnabled,
  };
}

/**
 * Находит или создаёт человека YourTask по аккаунту YourSpace при входе.
 * Обычно человек уже есть: его создала синхронизация каталога, а перед входом профиль перечитан
 * (docs/adr/0009). Создаём здесь, только если каталог был недоступен. По почте не связываем: сопоставление
 * людей, заведённых до перехода, — дело синхронизации и отчёта.
 */
export async function provisionUser(
  orm: Orm,
  identity: Identity,
  superadminEmails: readonly string[],
  options?: { issuer: string; external: boolean; bootstrapSubject: string },
): Promise<UserRow> {
  return await orm.transaction(async () => {
    const now = Date.now();
    const email = identity.email.toLowerCase();
    const external = options?.external ?? false;
    // External role/email claims never grant local administrative access.
    const promote =
      (!external && (identity.role === "superadmin" || superadminEmails.includes(email))) ||
      (Boolean(options?.bootstrapSubject) && options?.bootstrapSubject === identity.subject && identity.mfa);
    const binding = options
      ? await orm
          .select()
          .from(identityBindings)
          .where(and(eq(identityBindings.issuer, options.issuer), eq(identityBindings.subject, identity.subject)))
          .get()
      : undefined;
    const existing = binding
      ? await orm.select().from(users).where(eq(users.id, binding.userId)).get()
      : external
        ? undefined
        : await orm.select().from(users).where(eq(users.yourspaceSubject, identity.subject)).get();
    const user = existing
      ? await orm
          .update(users)
          .set({
            lastLoginAt: now,
            // Only external OIDC installations own their roles locally. A failed
            // YourSpace refresh must never turn a previous role into a grant.
            role: promote ? "superadmin" : external ? existing.role : "member",
          })
          .where(eq(users.id, existing.id))
          .returning()
          .get()
      : await orm
          .insert(users)
          .values({
            id: randomUUID(),
            yourspaceSubject: external ? null : identity.subject,
            email: email || null,
            name: identity.name,
            role: promote ? "superadmin" : "member",
            locale: identity.locale ?? "ru",
            isTest: false,
            catalogMatch: "created",
            createdAt: now,
            updatedAt: now,
            lastLoginAt: now,
          })
          .returning()
          .get();
    if (options && !binding)
      await orm
        .insert(identityBindings)
        .values({
          issuer: options.issuer,
          subject: identity.subject,
          userId: user.id,
        })
        .run();
    return user;
  });
}

export async function setLocale(orm: Orm, userId: string, locale: Locale): Promise<UserRow> {
  return await orm.update(users).set({ locale, updatedAt: Date.now() }).where(eq(users.id, userId)).returning().get();
}

export async function setAnimationsEnabled(orm: Orm, userId: string, animationsEnabled: boolean): Promise<UserRow> {
  return await orm
    .update(users)
    .set({ animationsEnabled, updatedAt: Date.now() })
    .where(eq(users.id, userId))
    .returning()
    .get();
}
