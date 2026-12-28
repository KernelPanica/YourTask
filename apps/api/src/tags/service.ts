import { activateConditionalRules } from "../tickets/workflow-conditions.js";
import { jsonEach } from "../db/product-sql.js";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService, forbidden } from "../access/service.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { historyService } from "../tickets/history.js";

export const folded = (tag: string) => tag.trim().normalize("NFKC").toLocaleLowerCase("ru");

async function labels(db: Database, viewer: UserRow): Promise<string[]> {
  const rows = (await db
    .prepare(
      `SELECT j.value AS name FROM tickets t, ${jsonEach(db)}(t.tags) j
     WHERE t.purged_at IS NULL AND t.tags <> '[]' AND ${visibleSql(viewer, "t.is_test")}
     GROUP BY j.value ORDER BY MIN(t.created_at), j.value`,
    )
    .all()) as { name: string }[];
  return rows.map((row) => row.name);
}

/** The first existing spelling is reused, including Cyrillic case variants. */
export async function canonicalTags(db: Database, tags: readonly string[], viewer: UserRow): Promise<string[]> {
  const known = new Map<string, string>();
  for (const label of await labels(db, viewer)) if (!known.has(folded(label))) known.set(folded(label), label);
  const seen = new Set<string>();
  return tags
    .map((tag) => tag.trim().normalize("NFKC"))
    .filter((tag) => {
      const key = folded(tag);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((tag) => known.get(folded(tag)) ?? tag);
}

export function tagService(db: Database) {
  const access = accessService(db);
  const canManage = async (viewer: UserRow) => {
    const ctx = await access.context(viewer);
    return ctx.superadmin || ctx.grants.some((grant) => Boolean(grant.rights.tags?.length));
  };
  return {
    async list(viewer: UserRow, query = "") {
      const unique = new Map<string, string>();
      for (const name of await labels(db, viewer)) if (!unique.has(folded(name))) unique.set(folded(name), name);
      return {
        items: [...unique.values()]
          .filter((name) => folded(name).includes(folded(query)))
          .sort((a, b) => a.localeCompare(b, "ru")),
        canManage: await canManage(viewer),
      };
    },
    async replace(viewer: UserRow, from: string, to: string) {
      if (!(await canManage(viewer))) throw forbidden("tags");
      const source = folded(from);
      const name = to.trim().normalize("NFKC");
      if (!source || !name || name.length > 60 || name.includes(",")) {
        throw new AppError(400, "validation_failed", "Use a tag of 1–60 characters without commas");
      }
      return await db.transaction(async () => {
        const rows = (await db
          .prepare(
            `SELECT id, tags, type_id, space_id, field_values FROM tickets WHERE purged_at IS NULL AND tags <> '[]' AND ${visibleSql(viewer)}`,
          )
          .all()) as { id: string; tags: string; type_id: string; space_id: string; field_values: string }[];
        const affected = rows.filter((row) => (JSON.parse(row.tags) as string[]).some((tag) => folded(tag) === source));
        if (!affected.length) throw new AppError(404, "not_found", "Tag not found");
        const rights = await access.evaluateMany(
          viewer,
          affected.map((row) => row.id),
        );
        if (affected.some((row) => !rights.get(row.id)?.rights.has("tags"))) throw forbidden("tags");
        const target =
          (await labels(db, viewer)).find((label) => folded(label) === folded(name) && folded(label) !== source) ??
          name;
        const update = db.prepare(
          "UPDATE tickets SET tags = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?",
        );
        const history = historyService(db);
        const now = Date.now();
        let changed = 0;
        for (const row of affected) {
          const before = JSON.parse(row.tags) as string[];
          const seen = new Set<string>();
          const after = before
            .map((tag) => (folded(tag) === source || folded(tag) === folded(target) ? target : tag))
            .filter((tag) => {
              const key = folded(tag);
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          if (JSON.stringify(after) === row.tags) continue;
          const subject = {
            id: row.id,
            typeId: row.type_id,
            spaceId: row.space_id,
            tags: before,
            values: JSON.parse(row.field_values),
          };
          await activateConditionalRules(db, subject);
          await update.run(JSON.stringify(after), now, viewer.id, row.id);
          await activateConditionalRules(db, { ...subject, tags: after });
          await history.record(
            row.id,
            { id: viewer.id, name: viewer.name, source: "person", detail: "tag maintenance" },
            [
              {
                field: "tags",
                from: { raw: before, text: before.join(", ") },
                to: { raw: after, text: after.join(", ") },
              },
            ],
            now,
          );
          changed += 1;
        }
        await access.log(viewer, "tags.replace", { from, to: target, changed });
        return { name: target, changed };
      })();
    },
  };
}
