import { reportComplexity } from "./report-complexity.js";
import { STATUS_COUNTS_LOAD } from "../wip/loads.js";
import { visibleTestBugs } from "./quality-report.js";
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
  archived_at: number | null;
};
type Entry = {
  ticket_id: string;
  id: number;
  at: number;
  field: string;
  actor_name: string | null;
  actor_id: string | null;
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
    SELECT h.ticket_id, h.id, h.at, h.field, h.actor_name,h.actor_id,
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
  const comments = (await db
    .prepare(
      `SELECT c.ticket_id,c.created_at AS at,c.author_id FROM ticket_comments c JOIN ${jsonEach(db)}(?) j ON j.value=c.ticket_id WHERE c.deleted_at IS NULL AND c.is_test=0`,
    )
    .all(JSON.stringify([...full.keys()]))) as { ticket_id: string; at: number; author_id: string | null }[];
  for (const comment of comments)
    entries.push({
      ticket_id: comment.ticket_id,
      id: 0,
      at: comment.at,
      actor_id: comment.author_id,
      actor_name: null,
      field: "comment",
      to: null,
    });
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

function project(row: Detail, assignees: Assignment[], history: Entry[], compact: boolean, cutoff = Infinity) {
  const historyIncomplete = row.history_incomplete === 1;
  const absence = isAbsenceType(row.type_id);
  const periods =
    historyIncomplete || absence
      ? []
      : buildStatusPeriods(
          history.filter(
            (entry) =>
              entry.at <= cutoff &&
              entry.ticket_id === row.id &&
              (entry.field === "status" || entry.field === "outcome"),
          ),
        );
  const updatedAt = new Date(row.updated_at).toISOString();
  const base = { key: row.key, titleOnly: false as const };
  if (compact) {
    const last = history.reduce((max, entry) => Math.max(max, entry.at), -Infinity);
    const actions = absence
      ? []
      : [
          ...new Map(
            history
              .filter((entry) => entry.actor_id && entry.field !== "created")
              .map((entry) => {
                const action = {
                  at: new Date(entry.at).toISOString(),
                  actorId: entry.actor_id!,
                  type: entry.field === "status" ? "status" : entry.field === "comment" ? "comment" : "edit",
                };
                return [JSON.stringify(action), action] as const;
              }),
          ).values(),
        ];
    const activity: WorkActivity & { epic?: true; actions?: { at: string; actorId: string; type: string }[] } = {
      ...(actions.length ? { actions } : {}),
      category: category(row),
      // Older readers still see an excluded category and never count an epic as a task.
      ...(row.is_system && row.type_key === "epic" ? { epic: true as const } : {}),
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
    status: {
      items: periods,
      ...(historyIncomplete ? { historyIncomplete } : {}),
      ...(Number.isFinite(cutoff)
        ? {
            // Activity exclusions apply only to WIP. Other report metrics may
            // include completed work on those types (for instance, an epic).
            reportIncluded: row.archived_at === null && !absence && row.outcome !== "cancelled",
            wipIncluded:
              row.archived_at === null &&
              !absence &&
              row.activity_category !== "excluded" &&
              row.outcome !== "cancelled",
          }
        : {}),
    },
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
          // One bounded status snapshot, including title-only cards.
          if (total > query.limit)
            throw new AppError(
              400,
              "validation_failed",
              "Refine the selection to the requested report limit (at most 10000 tickets)",
            );
          const asOf = Date.now();
          const rows = [];
          for (let i = 0; i < ids.length; i += 100)
            rows.push(
              ...(await projectActivityItems(
                db,
                tickets,
                viewer,
                ctx,
                ids.slice(i, i + 100),
                accs,
                false,
                undefined,
                asOf,
              )),
            );
          const bugs = await visibleTestBugs(db, tickets, viewer, ctx, accs, ids, asOf);
          const closures = new Map<string, number>();
          for (const row of rows) {
            if (!("status" in row) || !row.status || row.status.historyIncomplete) continue;
            const last = row.status.items.at(-1);
            if (last?.category === "done" && last.leftAt === null && last.outcome !== "cancelled")
              closures.set(row.key, Date.parse(last.enteredAt));
          }
          const complexity = await reportComplexity(db, tickets, ids, accs, closures);
          // History has no snapshots of workload settings. As with waiting, use the
          // current status policy in this transaction. Removed statuses are not active.
          const statusIds = new Set(
            rows.flatMap((row) => ("status" in row && row.status ? row.status.items.map((p) => p.statusId) : [])),
          );
          const flags = statusIds.size
            ? ((await db
                .prepare(
                  `SELECT s.id,s.waiting,${STATUS_COUNTS_LOAD} AS counts_load FROM scheme_statuses s JOIN ${jsonEach(db)}(?) j ON j.value=s.id`,
                )
                .all(JSON.stringify([...statusIds]))) as { id: string; waiting: number; counts_load: number }[])
            : [];
          const policy = new Map(flags.map((s) => [s.id, { waiting: !!s.waiting, countsLoad: s.counts_load === 1 }]));
          const items = rows.map((row) => {
            if (row.titleOnly) return { key: row.key, titleOnly: true };
            if ("status" in row && row.status)
              return {
                key: row.key,
                titleOnly: false,
                status: {
                  ...row.status,
                  items: row.status.items.map((p) => ({
                    ...p,
                    ...(policy.get(p.statusId) ?? { waiting: null, countsLoad: false }),
                  })),
                  asOf: new Date(asOf).toISOString(),
                  sizeValues: complexity.values.get(row.key) ?? {},
                  closureSizeValues: complexity.closureValues.get(row.key) ?? {},
                  ...(bugs.has(row.key)
                    ? { testBugs: bugs.get(row.key)!.bugs, testBugsComplete: bugs.get(row.key)!.complete }
                    : {}),
                },
              };
            throw new Error("Missing status history");
          });
          return {
            view: query.view,
            total,
            items,
            asOf: new Date(asOf).toISOString(),
            complexityFields: complexity.fields,
          };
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
  cutoff = Infinity,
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
      t.title,t.status_id,t.start_date,t.end_date,t.outcome,t.cancel_reason,t.updated_at,t.history_incomplete,t.archived_at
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
    if (row) return project(row, people.get(id) ?? [], logs.get(id) ?? [], compact, cutoff);
    if (accs.get(id)?.level === "title" && keys.has(id)) return { key: keys.get(id)!, titleOnly: true as const };
    throw new Error("Inconsistent activity page");
  });
  return items;
}
