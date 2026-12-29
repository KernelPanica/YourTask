import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { viewerAssignments, type AppliedGrant } from "../access/assignments.js";
import { isApplicationAdministrator } from "../access/policy.js";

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

export async function canManageAbsence(
  db: Database,
  viewer: UserRow,
  personId: string,
  grants?: readonly AppliedGrant[],
): Promise<boolean> {
  return (
    viewer.id === personId ||
    (await isAbsenceAdministrator(db, viewer, grants)) ||
    (await absenceManagers(db, personId)).includes(viewer.id)
  );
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
  const administrator = await isAbsenceAdministrator(db, viewer);
  return (
    (await db
      .prepare(
        `SELECT u.id FROM users u WHERE u.deactivated_at IS NULL AND ${visibleSql(viewer, "u.is_test")}
    AND (? OR u.id = ? OR EXISTS (SELECT 1 FROM feature_team_members m JOIN feature_teams t ON t.id = m.team_id
      WHERE m.user_id = u.id AND t.pm_id = ?) OR EXISTS (SELECT 1 FROM guild_members m JOIN guilds g ON g.id = m.guild_id
      WHERE m.user_id = u.id AND g.lead_id = ?)) ORDER BY u.name`,
      )
      .all(administrator ? 1 : 0, viewer.id, viewer.id, viewer.id)) as { id: string }[]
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

// Configuration is scoped to the database/application instance, never an absence registry.
type CapacityFields = { startMinute?: string; endMinute?: string; substitute?: string };
const capacityFields = new WeakMap<Database, CapacityFields>();
export function configureAbsenceCapacity(db: Database, fields: CapacityFields | undefined) {
  if (fields) capacityFields.set(db, fields);
  else capacityFields.delete(db);
}
export function validAbsenceCapacityValues(
  db: Database,
  values: Record<string, unknown> | undefined,
  period?: {
    startDate: string | null | undefined;
    endDate: string | null | undefined;
    previous?: Record<string, unknown>;
  },
): boolean {
  const fields = capacityFields.get(db);
  for (const [key, value] of Object.entries(values ?? {})) {
    if (key === ABSENCE_REASON) continue;
    if (!fields || !Object.values(fields).includes(key)) return false;
    if (value === null || value === "") continue;
    if (key === fields.startMinute || key === fields.endMinute) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1440)
        throw new AppError(400, "validation_failed", "Absence bounds must be local minutes from 0 to 1440");
    } else if (typeof value !== "string") return false;
  }
  const merged = { ...period?.previous, ...values };
  if (
    fields?.startMinute &&
    fields.endMinute &&
    period?.startDate === period?.endDate &&
    typeof merged[fields.startMinute] === "number" &&
    typeof merged[fields.endMinute] === "number" &&
    Number(merged[fields.startMinute]) >= Number(merged[fields.endMinute])
  )
    throw new AppError(400, "validation_failed", "The local absence start must precede its end");
  return true;
}
export function absenceCapacityFieldKeys(db: Database): string[] {
  return Object.values(capacityFields.get(db) ?? {}).filter((key): key is string => typeof key === "string");
}

/** Batch actions are reserved for organizational managers; ordinary self-service stays singular. */
export async function canBatchAbsences(db: Database, viewer: UserRow): Promise<boolean> {
  if (await isAbsenceAdministrator(db, viewer)) return true;
  return Boolean(
    await db
      .prepare("SELECT id FROM feature_teams WHERE pm_id=? UNION SELECT id FROM guilds WHERE lead_id=? LIMIT 1")
      .get(viewer.id, viewer.id),
  );
}

async function isAbsenceAdministrator(
  db: Database,
  viewer: UserRow,
  grants?: readonly AppliedGrant[],
): Promise<boolean> {
  return (
    viewer.role === "superadmin" ||
    (grants ?? (await viewerAssignments(db, viewer)).grants).some(isApplicationAdministrator)
  );
}
