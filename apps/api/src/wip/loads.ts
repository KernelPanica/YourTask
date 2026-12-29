import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { byLoad, bySeverity, loadLevel, type BoardWip, type PersonLoad } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService, type ViewerContext } from "../access/service.js";
import { toPersonRef, type PersonRefRow } from "../directory/common.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import { AppError } from "../errors.js";

const ELIGIBLE = `t.deleted_at IS NULL AND t.archived_at IS NULL AND t.type_id <> 'type-absence'
  AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id=t.id)`;
const IN_PROGRESS = "s.category = 'in_progress' AND s.waiting = 0";
/** Keep live reports, status histories and personal workload on the same status policy. */
export const STATUS_COUNTS_LOAD = `COALESCE(s.counts_load, CASE WHEN ${IN_PROGRESS} THEN 1 ELSE 0 END)`;
export const ACTIVE_WIP = `${ELIGIBLE} AND ${IN_PROGRESS}`;
const PERSON_LIMIT = `${ACTIVE_WIP} AND s.counts_person_limit = 1 AND (t.outcome IS NULL OR t.outcome <> 'cancelled')`;
export const LOAD_WIP = `${ELIGIBLE}
  AND ${STATUS_COUNTS_LOAD} = 1
  AND (t.outcome IS NULL OR t.outcome <> 'cancelled')`;

export async function allLoads(
  db: Database,
  isTest = true,
  now = Date.now(),
  personIds?: readonly string[],
  mode: "display" | "enforce" = "display",
): Promise<PersonLoad[]> {
  if (personIds?.length === 0) return [];
  // Expose small audience cardinalities to PostgreSQL's planner. The JSON table
  // function otherwise encourages a global ticket scan before audience filtering.
  // Retain a single parameter for unusually large audiences (driver bind limits).
  const scopeParams = personIds ? (personIds.length <= 1000 ? [...personIds] : [JSON.stringify(personIds)]) : [];
  const scope = personIds
    ? personIds.length <= 1000
      ? scopeParams.map(() => "?").join(",")
      : `SELECT value FROM ${jsonEach(db)}(?)`
    : null;
  const settings = (await db.prepare("SELECT default_norm FROM wip_settings WHERE id=1").get()) as {
    default_norm: number;
  };
  const day = new Date(now).toISOString().slice(0, 10);
  const rows = (await db
    .prepare(
      `SELECT id,name,email,deactivated_at IS NOT NULL AS deactivated,wip_limit
    FROM users WHERE deactivated_at IS NULL AND (? = 1 OR is_test=0)
      ${scope === null ? "" : `AND id IN (${scope})`}`,
    )
    .all(+isTest, ...scopeParams)) as (PersonRefRow & { wip_limit: number | null })[];
  const absent = new Set(
    (
      (await db
        .prepare(
          `SELECT DISTINCT ap.user_id FROM tickets a
    JOIN ticket_people ap ON ap.ticket_id=a.id AND ap.role='assignee'
    WHERE a.type_id=? AND a.deleted_at IS NULL AND a.archived_at IS NULL
    AND a.cancel_reason IS NULL AND (a.outcome IS NULL OR a.outcome<>'cancelled')
    AND a.start_date<=? AND a.end_date>=? AND (? = 1 OR a.is_test=0)`,
        )
        .all(ABSENCE_TYPE_ID, day, day, +isTest)) as { user_id: string }[]
    ).map((x) => x.user_id),
  );
  // Deduplicate roles before ticket lookup and JSON extraction. Materializing this
  // narrow relation also keeps PostgreSQL from scanning all active tickets before
  // restricting to the audience's indexed assignments.
  const contributions = (await db
    .prepare(
      `WITH assignments AS MATERIALIZED (
        SELECT DISTINCT p.user_id,p.ticket_id FROM ticket_people p
        WHERE p.role IN ('assignee','tester')
          ${scope === null ? "" : `AND p.user_id IN (${scope})`}
      )
      SELECT p.user_id,${jsonExtract(db)}(t.field_values,'$.team') AS team_id,
    ft.name AS team_name,count(*) AS count FROM assignments p
    JOIN tickets t ON t.id=p.ticket_id JOIN scheme_statuses s ON s.id=t.status_id
    LEFT JOIN feature_teams ft ON ft.id=${jsonExtract(db)}(t.field_values,'$.team')
    WHERE ${mode === "enforce" ? PERSON_LIMIT : LOAD_WIP} AND (? = 1 OR t.is_test=0)
    GROUP BY p.user_id,${jsonExtract(db)}(t.field_values,'$.team'),ft.name`,
    )
    .all(...scopeParams, +isTest)) as {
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
  const managers = async (sql: string) => {
    const result = new Map<string, string[]>();
    for (const entry of (await db.prepare(sql).all()) as { user_id: string; id: string }[]) {
      const ids = result.get(entry.user_id) ?? [];
      if (!ids.includes(entry.id)) ids.push(entry.id);
      result.set(entry.user_id, ids);
    }
    return result;
  };
  const pms = await managers(
    "SELECT m.user_id,t.pm_id AS id FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE t.pm_id IS NOT NULL",
  );
  const leads = await managers(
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

export async function overloadedPersonIds(db: Database, isTest = true, viewer?: UserRow): Promise<string[]> {
  const loads = viewer ? (await workload(db, viewer)).panel : await allLoads(db, isTest);
  return loads.filter((x) => x.level === "over").map((x) => x.person.id);
}

export async function workload(
  db: Database,
  viewer: UserRow,
  spaceId?: string,
  provided?: ViewerContext,
): Promise<BoardWip> {
  const access = accessService(db);
  const ctx = provided ?? (spaceId ? await access.context(viewer) : undefined);
  if (spaceId) {
    const spaces = await access.visibleSpaceIds(viewer, ctx);
    const exists = await db
      .prepare("SELECT 1 FROM spaces WHERE id=? AND (? = 1 OR is_test=0)")
      .get(spaceId, +viewer.isTest);
    if (!exists || (spaces !== "all" && !spaces.has(spaceId))) throw new AppError(404, "not_found", "Space not found");
  }
  const admin =
    viewer.role === "superadmin" || (spaceId && (await access.spaceRights(viewer, spaceId, ctx)).has("wip_override"));
  // Ordinary viewers only need their own load and the people they manage. Limit the
  // indexed assignment lookup before aggregating, rather than calculating every person's load.
  const personIds = admin
    ? undefined
    : (
        (await db
          .prepare(
            `SELECT ? AS id
               UNION SELECT m.user_id FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id WHERE t.pm_id=?
               UNION SELECT m.user_id FROM guild_members m JOIN guilds g ON g.id=m.guild_id WHERE g.lead_id=?`,
          )
          .all(viewer.id, viewer.id, viewer.id)) as { id: string }[]
      ).map((row) => row.id);
  const all = await allLoads(db, viewer.isTest, Date.now(), personIds);
  const responsible = (load: PersonLoad) =>
    load.person.id === viewer.id || load.audience.pms.includes(viewer.id) || load.audience.leads.includes(viewer.id);
  const panel = all.filter((load) => admin || responsible(load));
  const banner = admin ? [] : panel.filter((load) => load.level === "over").sort(bySeverity);
  const teamRows = (await db
    .prepare(`SELECT id,name FROM feature_teams WHERE (? = 1 OR is_test=0)`)
    .all(+viewer.isTest)) as { id: string; name: string }[];
  const membersByTeam = new Map<string, string[]>();
  for (const member of (await db
    .prepare(
      `SELECT m.team_id,m.user_id FROM feature_team_members m
     JOIN users u ON u.id=m.user_id JOIN feature_teams t ON t.id=m.team_id
     WHERE u.deactivated_at IS NULL AND (? = 1 OR u.is_test=0) AND (? = 1 OR t.is_test=0)`,
    )
    .all(+viewer.isTest, +viewer.isTest)) as { team_id: string; user_id: string }[]) {
    const members = membersByTeam.get(member.team_id) ?? [];
    members.push(member.user_id);
    membersByTeam.set(member.team_id, members);
  }
  const teams = teamRows.flatMap((team) => {
    const members = membersByTeam.get(team.id) ?? [];
    const visible = all.filter((x) => members.includes(x.person.id));
    if (!admin && !visible.some(responsible)) return [];
    // Team totals are private to the PM or an administrator.
    if (!admin && (visible.length !== members.length || !visible.every(responsible))) return [];
    return [{ ...team, size: visible.length, overloaded: visible.filter((x) => x.level === "over").length }];
  });
  const settings = (await db.prepare("SELECT team_share FROM wip_settings WHERE id=1").get()) as { team_share: number };
  const blocked = Boolean(
    spaceId && (await db.prepare("SELECT 1 FROM spaces WHERE id=? AND wip_mode='block'").get(spaceId)),
  );
  return {
    panel,
    banner,
    selfOverloaded: banner.some((x) => x.person.id === viewer.id),
    teams,
    teamShare: settings.team_share,
    blocked,
  };
}
