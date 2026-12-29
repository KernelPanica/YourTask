import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import type { TicketService } from "../tickets/service.js";
import { designLeads } from "../tickets/design-leads.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import { planning, calendarPeriods, scheduleTeams } from "./planning-settings.js";
import { calendarCapacity, workloadCapacityConfiguration } from "./workload-capacity.js";
export type AvailabilityImpact = {
  key: string;
  role: string;
  personId?: string;
  personName?: string;
  from: string | null;
  to: string | null;
  state: "available" | "absence-risk" | "unavailable" | "unknown";
  availableHours?: number;
  periods?: { startDate: string; endDate: string; startMinute?: number; endMinute?: number }[];
};
/** Viewer-readable assignments and catalog facts only. Never returns reasons or hidden absence keys. */
export async function roadmapAvailability(db: Database, tickets: TicketService, viewer: UserRow, keys: string[]) {
  const validDay = (v: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  const { schedules } = await planning(db);
  const scheduleCache = new Map<string, ReturnType<typeof calendarPeriods>>();
  const config = workloadCapacityConfiguration(db),
    impacts: AvailabilityImpact[] = [],
    revisions: unknown[] = [];
  for (const key of keys) {
    const t = await tickets.get(viewer, key);
    const status = (await db
      .prepare("SELECT category,responsible_roles FROM scheme_statuses WHERE id=?")
      .get(t.statusId)) as { category: string; responsible_roles: string };
    if (status.category === "done" || t.typeId === ABSENCE_TYPE_ID) continue;
    const roles = JSON.parse(status.responsible_roles) as string[];
    revisions.push([key, t.version, status.responsible_roles]);
    const actors: { id: string; name?: string; role: string }[] = [];
    let masked =
      roles.some((role) => !["assignees", "tester", "pm", "gd"].includes(role)) ||
      (roles.includes("assignees") && !t.people.assignees.length);
    // Ordinary assignments remain relevant to the overall plan. Add the configured current-stage roles.
    if (t.masked.some((k) => ["assignee", "assignees"].includes(k))) masked = true;
    else actors.push(...t.people.assignees.map((p) => ({ ...p, role: "assignee" })));
    if (roles.includes("tester")) {
      if (t.masked.some((k) => ["tester", "reviewers"].includes(k))) masked = true;
      else {
        const reviewers = t.people.reviewers ?? (t.people.tester ? [t.people.tester] : []);
        if (!reviewers.length) masked = true;
        actors.push(...reviewers.map((p) => ({ ...p, role: "tester" })));
      }
    }
    if (roles.includes("pm")) {
      if (t.masked.includes("team")) masked = true;
      else if (typeof t.values.team === "string") {
        const p = (await db
          .prepare("SELECT u.id,u.name FROM feature_teams f JOIN users u ON u.id=f.pm_id WHERE f.id=?")
          .get(t.values.team)) as { id: string; name: string } | undefined;
        if (p) actors.push({ ...p, role: "pm" });
        else masked = true;
      } else masked = true;
    }
    if (roles.includes("gd")) {
      if (t.masked.includes("stream")) masked = true;
      else {
        const ids = await designLeads(db, t.values.stream);
        if (!ids.length) masked = true;
        for (const id of ids) actors.push({ id, role: "gd" });
      }
    }
    const base = { key, from: t.startDate, to: t.endDate };
    if (masked || !actors.length) impacts.push({ ...base, role: "responsible", state: "unknown" });
    const seen = new Set<string>();
    for (const actor of actors) {
      if (seen.has(actor.id + ":" + actor.role)) continue;
      seen.add(actor.id + ":" + actor.role);
      const identity = {
        ...base,
        role: actor.role,
        personId: actor.id,
        ...(config && actor.name ? { personName: actor.name } : {}),
      };
      const person = (await db
        .prepare(
          "SELECT u.name,u.yourspace_subject,u.deactivated_at,c.availability_hours,c.timezone,c.masks,c.revision,c.synced_at FROM users u LEFT JOIN catalog_profiles c ON c.user_id=u.id WHERE u.id=?",
        )
        .get(actor.id)) as
        | {
            name: string;
            yourspace_subject: string | null;
            deactivated_at: number | null;
            availability_hours: number | null;
            timezone: string | null;
            masks: string | null;
            revision: number | null;
            synced_at: number | null;
          }
        | undefined;
      if (config && !identity.personName && person?.name) identity.personName = person.name;
      const calendar = person?.yourspace_subject ? config?.calendars?.[person.yourspace_subject] : undefined;
      if (!scheduleCache.has(actor.id)) {
        const teams = await scheduleTeams(db, [actor.id], schedules);
        scheduleCache.set(actor.id, calendarPeriods(schedules, actor.id, teams.get(actor.id) ?? [], calendar));
      }
      const history = scheduleCache.get(actor.id)!;
      revisions.push([key, actor.role, actor.id, person, calendar, history]);
      if (!t.startDate || !t.endDate || !validDay(t.startDate) || !validDay(t.endDate) || t.startDate > t.endDate) {
        impacts.push({ ...identity, state: "unknown" });
        continue;
      }
      const rows = (await db
        .prepare(
          "SELECT a.id,a.key,a.version,a.start_date,a.end_date,a.field_values FROM tickets a JOIN ticket_people p ON p.ticket_id=a.id AND p.role='assignee' WHERE p.user_id=? AND a.type_id=? AND a.deleted_at IS NULL AND a.archived_at IS NULL AND a.cancel_reason IS NULL AND COALESCE(a.outcome,'')<>'cancelled' AND (a.start_date IS NULL OR a.end_date IS NULL OR (a.start_date<=? AND a.end_date>=?)) ORDER BY a.id",
        )
        .all(actor.id, ABSENCE_TYPE_ID, t.endDate, t.startDate)) as {
        id: string;
        key: string;
        version: number;
        start_date: string | null;
        end_date: string | null;
        field_values: string;
      }[];
      const periods: NonNullable<AvailabilityImpact["periods"]> = [];
      let unknown = false;
      for (const a of rows) {
        // Include source versions in the private confirmation hash even when an overlap stays a risk.
        revisions.push([a.id, a.version]);
        try {
          const absence = await tickets.get(viewer, a.key);
          if (
            absence.masked.some((k) => ["startDate", "endDate", "assignee", "assignees"].includes(k)) ||
            !a.start_date ||
            !a.end_date ||
            !validDay(a.start_date) ||
            !validDay(a.end_date) ||
            a.start_date > a.end_date
          ) {
            unknown = true;
            continue;
          }
          const values = JSON.parse(a.field_values) as Record<string, unknown>,
            fields = config?.fields;
          const minute = (field: string | undefined) =>
            field &&
            !absence.masked.includes(field) &&
            typeof values[field] === "number" &&
            Number.isInteger(values[field]) &&
            Number(values[field]) >= 0 &&
            Number(values[field]) <= 1440
              ? Number(values[field])
              : undefined;
          const startMinute = minute(fields?.startMinute),
            endMinute = minute(fields?.endMinute);
          if (
            (fields?.startMinute && startMinute === undefined) ||
            (fields?.endMinute && endMinute === undefined) ||
            (a.start_date === a.end_date && (startMinute ?? 0) >= (endMinute ?? 1440))
          ) {
            unknown = true;
            continue;
          }
          periods.push({
            startDate: a.start_date,
            endDate: a.end_date,
            ...(startMinute === undefined ? {} : { startMinute }),
            ...(endMinute === undefined ? {} : { endMinute }),
          });
        } catch (error) {
          if (!error || typeof error !== "object" || !("status" in error) || ![403, 404].includes(Number(error.status)))
            throw error;
          unknown = true;
        }
      }
      const masks = JSON.parse(person?.masks ?? "{}") as Record<string, unknown>;
      const hours =
        unknown || !person || "availabilityHours" in masks || "timezone" in masks
          ? null
          : calendarCapacity(
              calendar,
              person.availability_hours,
              person.timezone,
              periods,
              t.startDate,
              t.endDate,
              history,
            );
      const common = {
        ...identity,
        ...(periods.length ? { periods } : {}),
        ...(hours === null || (person?.deactivated_at !== null && person?.deactivated_at !== undefined)
          ? {}
          : { availableHours: hours }),
      };
      impacts.push({
        ...common,
        state:
          person?.deactivated_at !== null && person?.deactivated_at !== undefined
            ? "unavailable"
            : unknown
              ? "unknown"
              : periods.length
                ? "absence-risk"
                : hours === null
                  ? "unknown"
                  : hours === 0
                    ? "unavailable"
                    : "available",
      });
    }
  }
  return { impacts, revisions };
}
