import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";

export const ABSENCE_REASON = "absence_reason";
export const ABSENCE_TYPE_ID = "type-absence";

export function isAbsenceType(typeId: string): boolean {
  return typeId === ABSENCE_TYPE_ID;
}

export async function absenceManagers(db: Database, personId: string): Promise<string[]> {
  return (
    (await db
      .prepare(
        `SELECT DISTINCT manager.id FROM users manager WHERE manager.deactivated_at IS NULL AND manager.id IN (
    SELECT t.pm_id FROM feature_team_members m JOIN feature_teams t ON t.id = m.team_id WHERE m.user_id = ?
    UNION SELECT g.lead_id FROM guild_members m JOIN guilds g ON g.id = m.guild_id WHERE m.user_id = ?
  )`,
      )
      .all(personId, personId)) as { id: string }[]
  ).map(({ id }) => id);
}

export async function absenceAssignee(db: Database, ticketId: string): Promise<string | null> {
  return (
    (
      (await db
        .prepare(
          "SELECT user_id FROM ticket_people WHERE ticket_id = ? AND role = 'assignee' ORDER BY position LIMIT 1",
        )
        .get(ticketId)) as { user_id: string } | undefined
    )?.user_id ?? null
  );
}

export async function isAbsencePm(db: Database, managerId: string, personId: string): Promise<boolean> {
  return Boolean(
    await db
      .prepare(
        `SELECT 1 FROM feature_team_members m JOIN feature_teams t ON t.id = m.team_id
    WHERE m.user_id = ? AND t.pm_id = ? LIMIT 1`,
      )
      .get(personId, managerId),
  );
}

export async function canManageAbsence(db: Database, viewer: UserRow, personId: string): Promise<boolean> {
  return viewer.role === "superadmin" || viewer.id === personId || (await isAbsencePm(db, viewer.id, personId));
}

export async function canReadAbsenceReason(
  db: Database,
  viewer: UserRow,
  ticketId: string,
  rights: ReadonlySet<string>,
): Promise<boolean> {
  if (viewer.role === "superadmin" || rights.has("view_absence_reason")) return true;
  const personId = await absenceAssignee(db, ticketId);
  return personId !== null && (personId === viewer.id || (await absenceManagers(db, personId)).includes(viewer.id));
}

export async function absencePeople(db: Database, viewer: UserRow): Promise<string[]> {
  return (
    (await db
      .prepare(
        `SELECT u.id FROM users u WHERE u.deactivated_at IS NULL AND ${visibleSql(viewer, "u.is_test")}
    AND (? OR u.id = ? OR EXISTS (SELECT 1 FROM feature_team_members m JOIN feature_teams t ON t.id = m.team_id
      WHERE m.user_id = u.id AND t.pm_id = ?)) ORDER BY u.name`,
      )
      .all(viewer.role === "superadmin" ? 1 : 0, viewer.id, viewer.id)) as { id: string }[]
  ).map(({ id }) => id);
}

export function validateAbsencePeriod(start: string | null | undefined, end: string | null | undefined) {
  const valid = (value: string | null | undefined) =>
    Boolean(
      value &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value,
    );
  if (!valid(start) || !valid(end) || start! > end!) {
    throw new AppError(400, "validation_failed", "Choose a valid absence period", [
      { field: "startDate", message: "provide both dates, with start no later than end" },
    ]);
  }
}

export async function absenceTitle(db: Database, personId: string, start: string, end: string): Promise<string> {
  const person = (await db.prepare("SELECT name FROM users WHERE id = ?").get(personId)) as
    | { name: string }
    | undefined;
  const date = (value: string) => value.slice(8, 10) + "." + value.slice(5, 7) + "." + value.slice(0, 4);
  return `Отсутствие: ${person?.name ?? "Участник"}, ${date(start)}–${date(end)}`;
}
