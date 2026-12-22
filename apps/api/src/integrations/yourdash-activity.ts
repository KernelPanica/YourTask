import { AppError } from "../errors.js";
import type { HistoryValue } from "@yourtask/contracts";
import {
  activityVersion,
  compactActivityPageSize,
  type ActivityCategory,
  type WorkActivity,
  type WorkCategory,
} from "@yourworkspace/client/activity";
import type { TicketAccess, ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { largeRead } from "../db/request-scheduling.js";
import { json } from "../ticket-types/common.js";
import { ABSENCE_REASON, isAbsenceType } from "../tickets/absence.js";
import { buildStatusPeriods } from "../tickets/history.js";
import type { TicketService } from "../tickets/service.js";
import type { TqlService } from "../tickets/tql-service.js";

type Query = { q: string; spaceId?: string; view?: "status"; offset: number; limit: number };
type Detail = {
  id: string;
  key: string;
  type_id: string;
  type_key: string;
  activity_category: WorkCategory | null;
  is_system: number;
  title: string;
  status_id: string;
  start_date: string | null;
  end_date: string | null;
  outcome: string | null;
  cancel_reason: string | null;
  updated_at: number;
  history_incomplete: number;
};
type Entry = {
  ticket_id: string;
  id: number;
  at: number;
  field: string;
  actor_name: string | null;
  to: HistoryValue | null;
};
type Assignment = { ticket_id: string; id: string; managed: number };
type Alias = { target_id: string; source_id: string };

function group<T>(rows: T[], key: (row: T) => string) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = result.get(id);
    if (list) list.push(row);
    else result.set(id, [row]);
  }
  return result;
}

async function assignments(db: Database, ids: string[], viewer: UserRow) {
  const roles = (await db
    .prepare(
      `
    SELECT p.ticket_id, u.id, CASE WHEN u.id = ?
      OR EXISTS (SELECT 1 FROM feature_team_members m JOIN feature_teams f ON f.id = m.team_id
        WHERE m.user_id = u.id AND f.pm_id = ?)
      OR EXISTS (SELECT 1 FROM guild_members m JOIN guilds g ON g.id = m.guild_id
        WHERE m.user_id = u.id AND g.lead_id = ?) THEN 1 ELSE 0 END AS managed
    FROM ticket_people p JOIN users u ON u.id = p.user_id
    JOIN ${jsonEach(db)}(?) j ON j.value = p.ticket_id
    WHERE p.role = 'assignee' ORDER BY p.position, lower(u.name)`,
    )
    .all(viewer.id, viewer.id, viewer.id, JSON.stringify(ids))) as Assignment[];
  return group(roles, (row) => row.ticket_id);
}

/** Preserve the separate visibility and masks of each historical, absorbed ticket.
 * Only assignment IDs and status transitions require actual values. */
async function journals(
  db: Database,
  tickets: TicketService,
  viewer: UserRow,
  ctx: Awaited<ReturnType<TicketService["access"]["context"]>>,
  selected: Detail[],
  rights: Map<string, TicketAccess>,
  assignees: Map<string, Assignment[]>,
) {
  const full = new Map(selected.map((d) => [d.id, rights.get(d.id)!]));
  const aliases = (await db
    .prepare(
      `SELECT source_id, target_id FROM ticket_redirects r
    JOIN ${jsonEach(db)}(?) j ON j.value = r.target_id`,
    )
    .all(JSON.stringify([...full.keys()]))) as Alias[];
  const owners = new Map<string, string>();
  if (aliases.length) {
    const sourceRights = await tickets.access.evaluateMany(
      viewer,
      aliases.map((a) => a.source_id),
      ctx,
    );
    for (const alias of aliases) {
      const source = sourceRights.get(alias.source_id);
      if (source?.level !== "full") continue;
      full.set(alias.source_id, source);
      owners.set(alias.source_id, alias.target_id);
    }
  }
  const masks = await tickets.access.maskedFieldsFor(new Map([...full].map(([id, access]) => [id, access.profiles])));
  for (const row of selected) {
    if (
      isAbsenceType(row.type_id) &&
      viewer.role !== "superadmin" &&
      !full.get(row.id)!.rights.has("view_absence_reason") &&
      !assignees.get(row.id)?.[0]?.managed
    )
      masks.get(row.id)!.add(ABSENCE_REASON);
  }
  const rows = (await db
    .prepare(
      `
    SELECT h.ticket_id, h.id, h.at, h.field, h.actor_name,
      CASE WHEN h.field IN ('status','outcome','people.assignees') THEN h.to_value END AS to_value
    FROM ticket_history h JOIN ${jsonEach(db)}(?) j ON j.value = h.ticket_id ORDER BY h.id`,
    )
    .all(JSON.stringify([...full.keys()]))) as (Omit<Entry, "to"> & { to_value: string | null })[];
  const entries: Entry[] = [];
  for (const { to_value, ...row } of rows) {
    const owner = owners.get(row.ticket_id);
    if (row.field.startsWith("values.")) {
      const field = row.field.slice(7);
      if (masks.get(row.ticket_id)!.has(field) || (owner && masks.get(owner)!.has(field))) continue;
    }
    entries.push({ ...row, to: to_value ? json<HistoryValue | null>(to_value, null) : null });
  }
  return group(entries, (row) => owners.get(row.ticket_id) ?? row.ticket_id);
}

function category(row: Detail): ActivityCategory {
  if (isAbsenceType(row.type_id)) return "absence";
  if (!row.is_system) return row.activity_category ?? "task";
  switch (row.type_key) {
    case "story":
    case "task":
    case "bug":
      return row.type_key;
    default:
      return "excluded";
  }
}

function project(row: Detail, assignees: Assignment[], history: Entry[], compact: boolean) {
  const historyIncomplete = row.history_incomplete === 1;
  const absence = isAbsenceType(row.type_id);
  const periods =
    historyIncomplete || absence
      ? []
      : buildStatusPeriods(
          history.filter(
            (entry) => entry.ticket_id === row.id && (entry.field === "status" || entry.field === "outcome"),
          ),
        );
  const updatedAt = new Date(row.updated_at).toISOString();
  const base = { key: row.key, titleOnly: false as const };
  if (compact) {
    const last = history.reduce((max, entry) => Math.max(max, entry.at), -Infinity);
    const activity: WorkActivity = {
      category: category(row),
      title: absence ? "" : row.title,
      statusId: row.status_id,
      startDate: row.start_date,
      endDate: row.end_date,
      cancelled: Boolean(row.cancel_reason) || ["canceled", "cancelled", "cancel"].includes(row.outcome ?? ""),
      historyIncomplete,
      updatedAt,
      lastChangeAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
      created: history.some((entry) => entry.field === "created"),
      assigneeIds: assignees.map((a) => a.id),
      assignments: absence
        ? []
        : history
            .filter((entry) => entry.field === "people.assignees")
            .map((entry) => ({
              at: new Date(entry.at).toISOString(),
              assigneeIds: entry.to === null ? [] : (entry.to.raw as string[]),
            })),
      periods: periods.map(({ statusId, name, category, enteredAt, leftAt }) => ({
        statusId,
        name,
        category,
        enteredAt,
        leftAt,
      })),
    };
    return { ...base, activity };
  }
  return {
    ...base,
    detail: {
      key: row.key,
      title: row.title,
      typeId: row.type_id,
      statusId: row.status_id,
      startDate: row.start_date,
      endDate: row.end_date,
      outcome: row.outcome,
      cancelReason: Boolean(row.cancel_reason),
      updatedAt,
      historyIncomplete,
      people: { assignees: assignees.map(({ id }) => ({ id })) },
    },
    history: {
      items: history
        .map((entry) => ({
          id: entry.id,
          at: new Date(entry.at).toISOString(),
          field: entry.field,
          ...(entry.field === "people.assignees" ? { to: entry.to === null ? null : { raw: entry.to.raw } } : {}),
        }))
        .reverse(),
    },
    status: { items: periods, ...(historyIncomplete ? { historyIncomplete } : {}) },
  };
}

/** One short, consistent read per page. Never carry permission decisions between requests. */
export async function readActivityPage(
  db: Database,
  tickets: TicketService,
  tql: TqlService,
  identify: () => Promise<UserRow>,
  query: Query,
  compact: boolean,
) {
  return largeRead(db, () =>
    db
      .transaction(async () => {
        if (db.dialect === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        const viewer = await identify();
        const ctx = await tickets.access.context(viewer);
        const { ids, total, accs } = await tql.match(viewer, await tql.parse(query.q), {
          ctx,
          spaceId: query.spaceId,
          page: { offset: query.offset, limit: query.limit },
        });
        if (query.view === "status") {
          // The analytics list has at most 500 entries, including title-only cards.
          // Keep the existing 100 readable-history limit even after a concurrent edit.
          const visible = ids.filter((id) => accs.get(id)?.level === "full");
          if (total > query.limit || visible.length > 100)
            throw new AppError(400, "validation_failed", "Refine the selection to at most 100 histories");
          const rows = ids.length ? await projectActivityItems(db, tickets, viewer, ctx, ids, accs, false) : [];
          const items = rows.map((row) => {
            if (row.titleOnly) return { key: row.key, titleOnly: true };
            if ("status" in row && row.status) return { key: row.key, titleOnly: false, status: row.status };
            throw new Error("Missing status history");
          });
          return { view: query.view, total, items };
        }
        const envelope = {
          total,
          ...(compact ? { contractVersion: activityVersion, maxPageSize: compactActivityPageSize } : {}),
        };
        if (!ids.length) return { ...envelope, items: [] };
        const items = await projectActivityItems(db, tickets, viewer, ctx, ids, accs, compact);
        return { ...envelope, items };
      })
      .deferred(),
  );
}

/** One bounded, permission-checked projection for both page and report readers. */
export async function projectActivityItems(
  db: Database,
  tickets: TicketService,
  viewer: UserRow,
  ctx: ViewerContext,
  ids: string[],
  accs: Map<string, TicketAccess>,
  compact: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const keys = new Map(
    (
      (await db
        .prepare(
          `SELECT t.id, t.key FROM tickets t
      JOIN ${jsonEach(db)}(?) j ON j.value = t.id`,
        )
        .all(JSON.stringify(ids))) as { id: string; key: string }[]
    ).map((row) => [row.id, row.key]),
  );
  signal?.throwIfAborted();
  const allowed = ids.filter((id) => accs.get(id)?.level === "full");
  const details = allowed.length
    ? ((await db
        .prepare(
          `SELECT t.id,t.key,t.type_id,tt.key AS type_key,tt.is_system,tt.activity_category,
      t.title,t.status_id,t.start_date,t.end_date,t.outcome,t.cancel_reason,t.updated_at,t.history_incomplete
      FROM tickets t JOIN ticket_types tt ON tt.id = t.type_id JOIN ${jsonEach(db)}(?) j ON j.value = t.id`,
        )
        .all(JSON.stringify(allowed))) as Detail[])
    : [];
  signal?.throwIfAborted();
  const byId = new Map(details.map((row) => [row.id, row]));
  const people = details.length ? await assignments(db, allowed, viewer) : new Map<string, Assignment[]>();
  signal?.throwIfAborted();
  const logs = details.length
    ? await journals(db, tickets, viewer, ctx, details, accs, people)
    : new Map<string, Entry[]>();
  const items = ids.map((id) => {
    const row = byId.get(id);
    if (row) return project(row, people.get(id) ?? [], logs.get(id) ?? [], compact);
    if (accs.get(id)?.level === "title" && keys.has(id)) return { key: keys.get(id)!, titleOnly: true };
    throw new Error("Inconsistent activity page");
  });
  return items;
}
