import { randomUUID } from "node:crypto";
import type { Database } from "../db/index.js";
import { TEST_SPACE, testAccounts, testPeople, testStructure } from "./accounts.js";

/**
 * Тестовые данные для разработки и автотестов (docs/adr/0006): тестовое пространство,
 * тестовые пользователи и структура команды с флагом is_test. Идемпотентно — запускается при каждом старте
 * и не трогает то, что уже есть (в том числе правки, сделанные вручную).
 */
export async function seedTestData(db: Database) {
  const now = Date.now();
  const idByEmail = async (email: string) =>
    (
      (await db
        .prepare("SELECT id FROM users WHERE email = ? AND is_test = 1 ORDER BY created_at LIMIT 1")
        .get(email)) as { id: string } | undefined
    )?.id ?? null;

  await db.transaction(async () => {
    await db
      .prepare(
        `INSERT INTO spaces (id, slug, name, is_test, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(randomUUID(), TEST_SPACE.slug, TEST_SPACE.name, now, now);
    const spaceId = ((await db.prepare("SELECT id FROM spaces WHERE slug = ?").get(TEST_SPACE.slug)) as { id: string })
      .id;

    const insertNew = db.prepare(
      `INSERT INTO users (id, yourspace_subject, email, name, role, locale, is_test, catalog_match, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT DO NOTHING`,
    );
    // Почта больше не уникальна (её ведёт каталог), поэтому повторный запуск проверяет наличие сам.
    const insertUser = async (id: string, subject: string | null, email: string, ...rest: unknown[]) => {
      if (subject && (await db.prepare("SELECT 1 FROM users WHERE yourspace_subject = ?").get(subject))) return;
      if (!subject && (await db.prepare("SELECT 1 FROM users WHERE email = ?").get(email))) return;
      await insertNew.run(id, subject, email, ...rest);
    };
    for (const account of testAccounts.filter((item) => item.seeded)) {
      await insertUser(
        randomUUID(),
        account.subject,
        account.email,
        account.name,
        account.role,
        account.locale,
        "subject",
        now,
        now,
      );
      // Only established demo accounts are members of the two sample workspaces.
      // An identity arriving through the login flow (including Vera) starts with no role.
      if (account.role === "member") {
        for (const slug of ["infrastructure", "production"]) {
          await db
            .prepare(
              `INSERT INTO access_grants (id, subject_kind, subject_id, space_id, profile_id, is_test, created_at)
            SELECT ?, 'person', ?, id, 'profile-member', 1, ? FROM spaces WHERE id = ? ON CONFLICT DO NOTHING`,
            )
            .run(`grant-test-${slug}-${account.login}`, await idByEmail(account.email), now, "space-" + slug);
        }
      }
      // Тестовое пространство — песочница: тестовые аккаунты в нём админы (docs/adr/0014).
      // Права по R-5.2 проверяются в стартовых пространствах («Производство» и др.).
      await db
        .prepare(
          `INSERT INTO access_grants (id, subject_kind, subject_id, space_id, profile_id, is_test, created_at)
         VALUES (?, 'person', ?, ?, 'profile-space-admin', 1, ?) ON CONFLICT DO NOTHING`,
        )
        .run(`grant-test-${account.login}`, await idByEmail(account.email), spaceId, now);
    }
    for (const person of testPeople)
      await insertUser(randomUUID(), null, person.email, person.name, "member", "ru", "unresolved", now, now);

    const groups = [
      {
        items: testStructure.teams.map((team) => ({ ...team, head: team.pm })),
        table: "feature_teams",
        head: "pm_id",
        members: "feature_team_members",
        column: "team_id",
      },
      {
        items: testStructure.guilds.map((guild) => ({ ...guild, head: guild.lead })),
        table: "guilds",
        head: "lead_id",
        members: "guild_members",
        column: "guild_id",
      },
    ];
    for (const group of groups) {
      for (const item of group.items) {
        const exists = await db.prepare(`SELECT id FROM ${group.table} WHERE name = ?`).get(item.name);
        if (exists) continue; // уже есть — не перетираем ручные правки
        const id = randomUUID();
        await db
          .prepare(
            `INSERT INTO ${group.table} (id, name, ${group.head}, is_test, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
          )
          .run(id, item.name, await idByEmail(item.head), now, now);
        for (const email of item.members) {
          await db
            .prepare(
              `INSERT INTO ${group.members} (${group.column}, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
            )
            .run(id, await idByEmail(email), now);
        }
      }
    }
  })();
}
