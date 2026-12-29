import type { FastifyPluginAsync } from "fastify";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { requireAdministrator } from "../access/administrator.js";
import { jsonEach } from "../db/product-sql.js";
import { accessService } from "../access/service.js";
import { activeSpaceSql } from "../spaces/lifecycle-state.js";
import { recordSecurityEvent } from "../security/audit.js";
import { AppError } from "../errors.js";
import { readWorkloadCapacityConfig, type WorkCalendar } from "./workload-capacity.js";

export type Schedule = { kind: "person" | "team"; id: string; from: string; calendar: WorkCalendar };
type Slice = { spaceId: string; label: string };
type Settings = { schedules: Schedule[]; slices: Slice[] };
type Option = { id: string; name: string };
export type CalendarPeriod = { from: string; source: "person" | "team" | "conflict"; calendar?: WorkCalendar };
const invalid = (): never => {
  throw new AppError(400, "validation_failed", "Invalid planning settings");
};

export async function planning(db: Database) {
  const row = (await db.prepare("SELECT settings,revision FROM task_planning_settings WHERE id=1").get()) as
    | { settings: string; revision: number }
    | undefined;
  const settings: Settings = row ? JSON.parse(row.settings) : { schedules: [], slices: [] };
  return { ...settings, revision: row?.revision ?? 0 };
}

/** Compute the calendar from all current memberships. Never send hidden team identifiers to Dash. */
export async function scheduleTeams(db: Database, ids: string[], schedules: Schedule[]) {
  const result = new Map<string, string[]>();
  if (!ids.length || !schedules.some((s) => s.kind === "team")) return result;
  const rows = (await db
    .prepare(
      `WITH requested AS (SELECT value AS id FROM ${jsonEach(db)}(?))
    SELECT m.user_id,m.team_id FROM feature_team_members m JOIN requested r ON r.id=m.user_id JOIN feature_teams f ON f.id=m.team_id WHERE f.is_test=0
    UNION SELECT f.pm_id AS user_id,f.id AS team_id FROM feature_teams f JOIN requested r ON r.id=f.pm_id WHERE f.is_test=0`,
    )
    .all(JSON.stringify(ids))) as { user_id: string; team_id: string }[];
  for (const row of rows) result.set(row.user_id, [...(result.get(row.user_id) ?? []), row.team_id]);
  return result;
}

export function calendarPeriods(schedules: Schedule[], id: string, teams: string[], fallback?: WorkCalendar) {
  const matching = schedules
    .filter((s) => (s.kind === "person" ? s.id === id : teams.includes(s.id)))
    .sort((a, b) => a.from.localeCompare(b.from));
  const result: CalendarPeriod[] = [];
  if (!matching.length) return result;
  const active = new Map<string, WorkCalendar>();
  let personal = fallback;
  for (const from of new Set(matching.map((s) => s.from))) {
    for (const s of matching)
      if (s.from === from) {
        if (s.kind === "person") personal = s.calendar;
        else active.set(s.id, s.calendar);
      }
    const variants = new Map([...active.values()].map((c) => [JSON.stringify(c), c]));
    if (personal) result.push({ from, source: "person", calendar: personal });
    else if (variants.size > 1) result.push({ from, source: "conflict" });
    else result.push({ from, source: "team", calendar: [...active.values()][0]! });
  }
  return result;
}

/** Never disclose another space through a global settings screen. */
async function options(db: Database, viewer: UserRow) {
  const visible = await accessService(db).visibleSpaceIds(viewer);
  const all = (await db
    .prepare(`SELECT s.id,s.name FROM spaces s WHERE s.is_test=0 AND ${activeSpaceSql("s")} ORDER BY s.name`)
    .all()) as Option[];
  const spaces = all.filter((s) => visible === "all" || visible.has(s.id));
  const teams = (await db.prepare("SELECT id,name FROM feature_teams WHERE is_test=0 ORDER BY name").all()) as Option[];
  const people = (await db
    .prepare(
      "SELECT id,name FROM users WHERE is_test=0 AND deactivated_at IS NULL AND yourspace_subject IS NOT NULL ORDER BY name",
    )
    .all()) as Option[];
  return { spaces, people, teams };
}
function allowed(s: Schedule, opts: Awaited<ReturnType<typeof options>>) {
  return (s.kind === "person" ? opts.people : opts.teams).some((p) => p.id === s.id);
}

export const planningRoutes: FastifyPluginAsync<{ db: Database; coreSpaceId?: string }> = async (
  app,
  { db, coreSpaceId },
) => {
  const url = "/api/v1/admin/planning";
  app.get(url, async (request, reply) => {
    const { user } = await requireAdministrator(request, db);
    const opts = await options(db, user),
      old = await planning(db);
    reply.header("Cache-Control", "private, no-store");
    return {
      ...opts,
      revision: old.revision,
      ...(opts.spaces.some((s) => s.id === coreSpaceId) ? { coreSpaceId } : {}),
      schedules: old.schedules.filter((s) => allowed(s, opts)),
      slices: old.slices.filter((s) => opts.spaces.some((x) => x.id === s.spaceId)),
    };
  });
  app.put(url, { bodyLimit: 512000 }, async (request) => {
    const { user } = await requireAdministrator(request, db);
    const body = request.body as Settings & { revision: number };
    if (
      !body ||
      !Number.isSafeInteger(body.revision) ||
      !Array.isArray(body.slices) ||
      !Array.isArray(body.schedules) ||
      body.slices.length > 30 ||
      body.schedules.length > 500
    )
      return invalid();
    return db.transaction(async () => {
      const opts = await options(db, user),
        old = await planning(db);
      const conflict = () => new AppError(409, "conflict", "Planning settings have changed");
      if (body.revision !== old.revision) throw conflict();
      const names = new Set<string>(),
        spaceIds = new Set(opts.spaces.map((s) => s.id));
      const slices = body.slices.map((s) => {
        if (
          !s ||
          typeof s.label !== "string" ||
          !s.label.trim() ||
          s.label.length > 80 ||
          !spaceIds.has(s.spaceId) ||
          names.has(s.spaceId)
        )
          return invalid();
        names.add(s.spaceId);
        return { spaceId: s.spaceId, label: s.label.trim() };
      });
      const schedules = body.schedules.map((s) => {
        if (
          !s ||
          !["person", "team"].includes(s.kind) ||
          !allowed(s, opts) ||
          typeof s.from !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(s.from) ||
          !Number.isFinite(Date.parse(s.from)) ||
          new Date(s.from).toISOString().slice(0, 10) !== s.from ||
          !s.calendar
        )
          return invalid();
        const key = JSON.stringify([s.kind, s.id, s.from]);
        if (names.has(key)) return invalid();
        names.add(key);
        if (
          s.calendar.exceptions !== undefined &&
          (!s.calendar.exceptions || typeof s.calendar.exceptions !== "object" || Array.isArray(s.calendar.exceptions))
        )
          return invalid();
        const calendar = {
          week: s.calendar.week,
          exceptions: Object.fromEntries(
            Object.entries(s.calendar.exceptions ?? {}).sort(([a], [b]) => a.localeCompare(b)),
          ),
        };
        try {
          readWorkloadCapacityConfig(JSON.stringify({ calendars: { rule: calendar } }));
        } catch {
          return invalid();
        }
        if (!calendar.week.flat().length || Object.keys(calendar.exceptions).some((d) => d < s.from)) return invalid();
        return { kind: s.kind, id: s.id, from: s.from, calendar };
      });
      const settings = JSON.stringify({
        slices: [...slices, ...old.slices.filter((s) => !spaceIds.has(s.spaceId))],
        schedules: [...schedules, ...old.schedules.filter((s) => !allowed(s, opts))],
      });
      const result = old.revision
        ? await db
            .prepare(
              "UPDATE task_planning_settings SET settings=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=1 AND revision=?",
            )
            .run(settings, Date.now(), user.id, old.revision)
        : await db
            .prepare(
              "INSERT INTO task_planning_settings(id,settings,revision,updated_at,updated_by) VALUES(1,?,1,?,?) ON CONFLICT DO NOTHING",
            )
            .run(settings, Date.now(), user.id);
      if (!result.changes) throw conflict();
      await recordSecurityEvent(db, user, "planning.settings", {
        revision: old.revision + 1,
        slices: slices.length,
        schedules: schedules.length,
      });
      return { revision: old.revision + 1 };
    })();
  });
};
