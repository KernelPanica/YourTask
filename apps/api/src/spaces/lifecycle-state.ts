import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

/** Retained metadata is not an active space. Ticket redirects resolve their survivor first. */
export const activeSpaceSql = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM space_lifecycle sl WHERE sl.space_id=${alias}.id AND sl.deleted_at IS NOT NULL)`;
export async function deletedSpaceIds(db: Database) {
  return new Set(
    (
      (await db.prepare("SELECT space_id FROM space_lifecycle WHERE deleted_at IS NOT NULL").all()) as {
        space_id: string;
      }[]
    ).map((row) => row.space_id),
  );
}
export async function requireActiveSpace(db: Database, id: string) {
  if (await db.prepare("SELECT 1 FROM space_lifecycle WHERE space_id=? AND deleted_at IS NOT NULL").get(id))
    throw new AppError(404, "not_found", "Space not found");
}
