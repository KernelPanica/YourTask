import { eq } from "drizzle-orm";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { jsonEach } from "../db/product-sql.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { AppError } from "../errors.js";
import type { CoreMembership } from "@yourtask/contracts";
/** Classification never expands the supplied people or the viewer's visible spaces. */
export async function coreSpaceMembership(db: Database, viewerId: string, ids: string[], spaceId?: string) {
  const result = new Map<string, CoreMembership>();
  if (!spaceId || !ids.length) return result;
  const viewer = await orm(db).select().from(users).where(eq(users.id, viewerId)).get();
  if (!viewer) return result;
  let space;
  try {
    space = await requireVisibleSpace(db, viewer, spaceId);
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return result;
    throw error;
  }
  const parameter = JSON.stringify(ids),
    each = jsonEach(db);
  const current = (await db
    .prepare(
      `SELECT DISTINCT g.subject_id AS id FROM access_grants g JOIN ${each}(?) p ON p.value=g.subject_id WHERE g.subject_kind='person' AND g.space_id=? AND ${viewer.isTest ? "1=1" : "g.is_test=0"} AND g.branch_id IS NULL AND g.field_key IS NULL AND g.field_value IS NULL`,
    )
    .all(parameter, space.id)) as { id: string }[];
  const present = new Set(current.map((r) => r.id));
  const detail = (await db.prepare("SELECT name FROM spaces WHERE id=?").get(space.id)) as { name: string };
  for (const id of ids) result.set(id, { spaceId: space.id, spaceName: detail.name, current: present.has(id) });
  return result;
}
