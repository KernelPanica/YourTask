import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { canSeeOverload } from "./audience.js";
import {
  byLoad,
  bySeverity,
  loadLevel,
  type BoardWip,
  type PersonLoad,
  type Ticket,
  type WipBlocked,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { toPersonRef, type PersonRefRow } from "../directory/common.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import { AppError } from "../errors.js";
import { tqlService } from "../tickets/tql.js";
import { ticketService } from "../tickets/service.js";
import { historyService } from "../tickets/history.js";

export const ACTIVE_WIP = `t.deleted_at IS NULL AND t.archived_at IS NULL AND t.type_id <> 'type-absence'
  AND s.category = 'in_progress' AND s.waiting = 0
  AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id=t.id)`;

export function allLoads(db: Database, isTest = true, now = Date.now(), personIds?: readonly string[]): PersonLoad[] {
  if (personIds?.length === 0) return [];
  const scopedIds = personIds ? JSON.stringify(personIds) : null;
  const scopeParams = scopedIds === null ? [] : [scopedIds];
  const settings = db.prepare("SELECT default_norm FROM wip_settings WHERE id=1").get() as { default_norm: number };
  const day = new Date(now).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT id,name,email,deactivated_at IS NOT NULL AS deactivated,wip_limit
    FROM users WHERE deactivated_at IS NULL AND (? = 1 OR is_test=0)
      ${scopedIds === null ? "" : `AND id IN (SELECT value FROM ${jsonEach(db)}(?))`}`,
    )
    .all(+isTest, ...scopeParams) as (PersonRefRow & { wip_limit: number | null })[];
  const absent = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT ap.user_id FROM tickets a
    JOIN ticket_people ap ON ap.ticket_id=a.id AND ap.role='assignee'
    JOIN scheme_statuses ast ON ast.id=a.status_id WHERE a.type_id=? AND a.deleted_at IS NULL
    AND ast.category<>'done' AND a.start_date<=? AND a.end_date>=? AND (? = 1 OR a.is_test=0)`,
        )
        .all(ABSENCE_TYPE_ID, day, day, +isTest) as { user_id: string }[]
    ).map((x) => x.user_id),
  );
  // Start with assignments rather than scanning every ticket; SQLite aggregates the distinct
  // ticket/person pair before JavaScript projects people and team totals.
  const contributions = db
    .prepare(
      `SELECT p.user_id,${jsonExtract(db)}(t.field_values,'$.team') AS team_id,
    ft.name AS team_name,count(DISTINCT t.id) AS count FROM ticket_people p
    JOIN tickets t ON t.id=p.ticket_id JOIN scheme_statuses s ON s.id=t.status_id
    LEFT JOIN feature_teams ft ON ft.id=${jsonExtract(db)}(t.field_values,'$.team')
    WHERE p.role IN ('assignee','tester') AND ${ACTIVE_WIP} AND (? = 1 OR t.is_test=0)
      ${scopedIds === null ? "" : `AND p.user_id IN (SELECT value FROM ${jsonEach(db)}(?))`}
    GROUP BY p.user_id,${jsonExtract(db)}(t.field_values,'$.team'),ft.name`,
    )
    .all(+isTest, ...scopeParams) as {
    user_id: string;
    team_id: string | null;
    team_name: string | null;
    count: number;
  }[];
  const byPerson = new Map<string, PersonLoad["teams"]>();
  for (const entry of contributions) {
    const list = byPerson.get(entry.user_id) ?? [];
    list.push({ id: entry.team_id, name: entry.team_name, count: entry.count });
    byPerson.set(entry.user_id, list);
  }
  const managers = (sql: string) => {
    const result = new Map<string, string[]>();
    for (const entry of db.prepare(sql).all() as { user_id: string; id: string }[]) {
      const ids = result.get(entry.user_id) ?? [];
      if (!ids.includes(entry.id)) ids.push(entry.id);
      result.set(entry.user_id, ids);
    }
    return result;
  };
  const pms = managers(
    "SELECT m.user_id,t.pm_id AS id FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE t.pm_id IS NOT NULL",
  );
  const leads = managers(
    "SELECT m.user_id,g.lead_id AS id FROM guild_members m JOIN guilds g ON g.id=m.guild_id WHERE g.lead_id IS NOT NULL",
  );
  return rows
    .map((row) => {
      const teams = byPerson.get(row.id) ?? [];
      const load = teams.reduce((sum, team) => sum + team.count, 0);
      const norm = absent.has(row.id) ? 0 : (row.wip_limit ?? settings.default_norm);
      return {
        person: toPersonRef(row),
        load,
        norm,
        level: loadLevel(load, norm),
        teams,
        audience: { pms: pms.get(row.id) ?? [], leads: leads.get(row.id) ?? [] },
      };
    })
    .sort(byLoad);
}

export function overloadedPersonIds(db: Database, isTest = true, viewer?: UserRow): string[] {
  const loads = viewer ? workload(db, viewer).panel : allLoads(db, isTest);
  return loads.filter((x) => x.level === "over").map((x) => x.person.id);
}

export function workload(db: Database, viewer: UserRow, spaceId?: string): BoardWip {
  const access = accessService(db);
  if (spaceId) {
    const spaces = access.visibleSpaceIds(viewer);
    const exists = db.prepare("SELECT 1 FROM spaces WHERE id=? AND (? = 1 OR is_test=0)").get(spaceId, +viewer.isTest);
    if (!exists || (spaces !== "all" && !spaces.has(spaceId))) throw new AppError(404, "not_found", "Space not found");
  }
  const admin =
    !viewer.lensProfileId &&
    (viewer.role === "superadmin" || (spaceId && access.spaceRights(viewer, spaceId).has("wip_override")));
  // Ordinary viewers only need their own load and the people they manage. Limit the
  // indexed assignment lookup before aggregating, rather than calculating every person's load.
  const personIds = admin
    ? undefined
    : viewer.lensProfileId
      ? []
      : (
          db
            .prepare(
              `SELECT ? AS id
               UNION SELECT m.user_id FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE t.pm_id=?
               UNION SELECT m.user_id FROM guild_members m JOIN guilds g ON g.id=m.guild_id WHERE g.lead_id=?`,
            )
            .all(viewer.id, viewer.id, viewer.id) as { id: string }[]
        ).map((row) => row.id);
  const all = allLoads(db, viewer.isTest, Date.now(), personIds);
  const responsible = (load: PersonLoad) =>
    !viewer.lensProfileId &&
    (load.person.id === viewer.id || load.audience.pms.includes(viewer.id) || load.audience.leads.includes(viewer.id));
  const panel = all.filter((load) => admin || responsible(load));
  const banner = admin ? [] : panel.filter((load) => load.level === "over").sort(bySeverity);
  const teams = (
    db.prepare(`SELECT id,name FROM feature_teams WHERE (? = 1 OR is_test=0)`).all(+viewer.isTest) as {
      id: string;
      name: string;
    }[]
  ).flatMap((team) => {
    const members = (
      db
        .prepare(
          `SELECT m.user_id AS id FROM feature_team_members m JOIN users u ON u.id=m.user_id
           WHERE m.team_id=? AND u.deactivated_at IS NULL AND (? = 1 OR u.is_test=0)`,
        )
        .all(team.id, +viewer.isTest) as { id: string }[]
    ).map((x) => x.id);
    const visible = all.filter((x) => members.includes(x.person.id));
    if (!admin && !visible.some(responsible)) return [];
    // Team totals are private to the PM or an administrator.
    if (!admin && (visible.length !== members.length || !visible.every(responsible))) return [];
    return [{ ...team, size: visible.length, overloaded: visible.filter((x) => x.level === "over").length }];
  });
  const settings = db.prepare("SELECT team_share FROM wip_settings WHERE id=1").get() as { team_share: number };
  const blocked = Boolean(spaceId && db.prepare("SELECT 1 FROM spaces WHERE id=? AND wip_mode='block'").get(spaceId));
  return {
    panel,
    banner,
    selfOverloaded: banner.some((x) => x.person.id === viewer.id),
    teams,
    teamShare: settings.team_share,
    blocked,
  };
}

function active(db: Database, ticket: Ticket | null): boolean {
  if (!ticket || ticket.archived || ticket.typeId === ABSENCE_TYPE_ID) return false;
  return Boolean(
    db
      .prepare("SELECT 1 FROM scheme_statuses WHERE id=? AND category='in_progress' AND waiting=0")
      .get(ticket.statusId),
  );
}
const participants = (ticket: Ticket) =>
  new Set([...ticket.people.assignees.map((x) => x.id), ...(ticket.people.tester ? [ticket.people.tester.id] : [])]);

/** Called inside the ticket write transaction so a rejected change also rolls back people/history. */
export function enforceWip(
  db: Database,
  viewer: UserRow,
  before: Ticket | null,
  after: Ticket,
  reason: string | undefined,
  keyPrefix: string,
) {
  if (reason !== undefined && !reason.trim())
    throw new AppError(400, "validation_failed", "Give a reason for overriding the WIP limit");
  if (after.archived || after.typeId === ABSENCE_TYPE_ID) return;
  const isActive = active(db, after);
  if (!isActive && db.prepare("SELECT 1 FROM scheme_statuses WHERE id=? AND category='done'").get(after.statusId))
    return;
  const wasActive = active(db, before);
  const moved = !before || before.spaceId !== after.spaceId || before.values.team !== after.values.team;
  const old = before && (wasActive || !isActive) ? participants(before) : new Set<string>();
  const added = [...participants(after)].filter((id) => !old.has(id) || moved);
  const changed = added.length > 0 || (isActive && (!wasActive || before?.statusId !== after.statusId || moved));
  if (!changed) return;
  const mode = db
    .prepare(
      `SELECT 1 FROM spaces WHERE id=? AND wip_mode='block'
    UNION SELECT 1 FROM feature_teams WHERE id=? AND wip_mode='block'`,
    )
    .get(after.spaceId, typeof after.values.team === "string" ? after.values.team : "");
  if (!mode) return;
  const loads = allLoads(db, viewer.isTest);
  const people = loads
    .filter((x) => added.includes(x.person.id) && x.level === "over")
    .map((x) => ({ id: x.person.id, name: x.person.name, load: x.load, norm: x.norm }));
  const scheme = db
    .prepare(
      `SELECT sc.id,ty.name,sc.wip_limit FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id JOIN ticket_types ty ON ty.id=sc.type_id WHERE s.id=?`,
    )
    .get(after.statusId) as { id: string; name: string; wip_limit: number | null };
  const previousScheme = before
    ? (db.prepare("SELECT scheme_id FROM scheme_statuses WHERE id=?").get(before.statusId) as { scheme_id: string })
        .scheme_id
    : null;
  const count = (
    db
      .prepare(
        `SELECT count(*) AS n FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id WHERE ${ACTIVE_WIP} AND s.scheme_id=? AND t.space_id=? AND (? = 1 OR t.is_test=0)`,
      )
      .get(scheme.id, after.spaceId, +viewer.isTest) as { n: number }
  ).n;
  const schemeBlocked =
    isActive &&
    scheme.wip_limit !== null &&
    count > scheme.wip_limit &&
    (!wasActive || previousScheme !== scheme.id || moved)
      ? { name: scheme.name, count, limit: scheme.wip_limit }
      : null;
  let zoneBlocked: WipBlocked["zone"] = null;
  const boards = db
    .prepare("SELECT id,query,zones FROM boards WHERE space_id=? AND (? = 1 OR is_test=0)")
    .all(after.spaceId, +viewer.isTest) as { id: string; query: string; zones: string }[];
  if (isActive && boards.length) {
    const internal = { ...viewer, role: "superadmin", lensProfileId: null } as UserRow;
    const tql = tqlService(db, ticketService(db, keyPrefix));
    for (const board of boards) {
      const zones = JSON.parse(board.zones) as {
        id: string;
        name: string;
        parentId: string | null;
        statuses: string[];
        wipLimit: number | null;
      }[];
      if (!zones.some((x) => x.wipLimit !== null)) continue;
      const members = tql.match(internal, tql.parse(board.query), { spaceId: after.spaceId }).ids;
      if (!members.includes(after.id)) continue;
      const statusName = (id: string) =>
        (db.prepare("SELECT name FROM scheme_statuses WHERE id=?").get(id) as { name: string }).name;
      const newName = statusName(after.statusId);
      const oldName = before ? statusName(before.statusId) : null;
      for (const zone of zones) {
        if (zone.wipLimit === null) continue;
        const statuses = new Set(zone.statuses);
        const visit = (id: string) => {
          for (const child of zones.filter((x) => x.parentId === id)) {
            child.statuses.forEach((x) => statuses.add(x));
            visit(child.id);
          }
        };
        visit(zone.id);
        if (!statuses.has(newName) || (wasActive && !moved && oldName && statuses.has(oldName))) continue;
        const n = (
          db
            .prepare(
              `SELECT count(*) AS n FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id
          JOIN ${jsonEach(db)}(?) j ON j.value=t.id WHERE ${ACTIVE_WIP} AND s.name IN (SELECT value FROM ${jsonEach(db)}(?))`,
            )
            .get(JSON.stringify(members), JSON.stringify([...statuses])) as { n: number }
        ).n;
        if (n > zone.wipLimit) {
          zoneBlocked = { name: zone.name, count: n, limit: zone.wipLimit };
          break;
        }
      }
      if (zoneBlocked) break;
    }
  }
  if (!people.length && !schemeBlocked && !zoneBlocked) return;
  const canOverride = accessService(db).evaluate(viewer, after.id).rights.has("wip_override");
  const details: WipBlocked = {
    people: canOverride ? people : people.filter((person) => canSeeOverload(db, viewer, person.id)),
    scheme: canOverride ? schemeBlocked : null,
    zone: canOverride ? zoneBlocked : null,
    canOverride,
  };
  if (!reason || !canOverride)
    throw new AppError(
      409,
      "wip_blocked",
      "WIP limit exceeded. Reassign work or ask an administrator for a reasoned exception.",
      undefined,
      { wip: details },
    );
  historyService(db).record(after.id, { id: viewer.id, name: viewer.name, source: "person" }, [
    { field: "wipOverride", from: null, to: { raw: reason.trim(), text: reason.trim() } },
  ]);
}
