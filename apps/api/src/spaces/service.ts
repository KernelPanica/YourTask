import { requireActiveSpace } from "./lifecycle-state.js";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService, type ViewerContext } from "../access/service.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";

/** Пространство, которое видит зритель, иначе 404. */
export async function requireVisibleSpace(db: Database, viewer: UserRow, id: string, ctx?: ViewerContext) {
  await requireActiveSpace(db, id);
  const row = (await db
    .prepare(`SELECT s.id, s.enforce_subordination FROM spaces s WHERE s.id = ? AND ${visibleSql(viewer, "s.is_test")}`)
    .get(id)) as { id: string; enforce_subordination: number } | undefined;
  const visible = row ? await accessService(db).visibleSpaceIds(viewer, ctx) : null;
  if (!row || !visible || (visible !== "all" && !visible.has(row.id))) {
    throw new AppError(404, "not_found", "Space not found");
  }
  return { id: row.id, enforceSubordination: row.enforce_subordination === 1 };
}
