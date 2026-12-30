import { planning, scheduleTeams, calendarPeriods, type CalendarPeriod } from "./planning-settings.js";
import type { WorkloadCapacityConfig, WorkCalendar } from "./workload-capacity.js";
import { type YourDashPerson, type CoreMembership } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { largeRead } from "../db/request-scheduling.js";
import { AppError } from "../errors.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import type { TicketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";
import { absenceRisks } from "./absence-risks.js";
import { roadmapDimensions } from "./roadmap-dimensions.js";
import { assignments } from "../access/assignments.js";
import { wholeSpace } from "../access/policy.js";
import { listYourDashPeople } from "./yourdash-people.js";

type Group = { id: string; name: string };
// Match the ACL fact batch so a full calendar doesn't repeat all joins per 100 cards.
const workloadBatch = 500;
export interface WorkloadSnapshot {
  version: 1;
  query: string;
  from: string;
  to: string;
  asOf: string;
  spaces: Group[];
  spaceId?: string;
  people: {
    id: string;
    subject: string;
    name: string;
    teams: Group[];
    guilds: Group[];
    membership?: YourDashPerson["membership"];
    concurrentNorm: number | null;
    workCalendar?: WorkCalendar;
    coreMembership?: CoreMembership;
    spaceMemberships?: CoreMembership[];
    calendarPeriods?: CalendarPeriod[];
  }[];
  items: {
    key: string;
    title: string;
    typeId: string;
    typeKey: string;
    category: string;
    statusName: string;
    waiting: boolean;
    countsLoad: boolean;
    startDate: string | null;
    endDate: string | null;
    datesMasked: boolean;
    assigneeIds: string[];
    reviewerIds: string[];
    assignmentsMasked: boolean;
    reviewersMasked: boolean;
    absenceRisk: boolean;
    parents: string[];
    predecessors: string[];
    dependencyIncomplete: boolean;
    estimates: {
      field: string;
      label: string;
      scaleId: string;
      unit: string | null;
      minDays: number | null;
      maxDays: number | null;
    }[];
  }[];
  absences: {
    key: string;
    personIds: string[];
    startDate: string;
    endDate: string;
    startMinute?: number;
    endMinute?: number;
    substituteId?: string;
  }[];
  limits: string[];
}
const day = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
type Row = {
  id: string;
  key: string;
  title: string;
  type_id: string;
  type_key: string;
  space_id: string;
  category: string;
  status_name: string;
  waiting: number;
  start_date: string | null;
  end_date: string | null;
  field_values: string;
};
/** Read-only viewer-scoped planning facts. No reason, invented calendar or effort allocation. */
export async function readYourDashWorkload(
  db: Database,
  tickets: TicketService,
  viewer: UserRow,
  input: {
    q: string;
    from: string;
    to: string;
    coreSpaceId?: string;
    spaceId?: string;
    signal?: AbortSignal;
    workloadCapacity?: WorkloadCapacityConfig | undefined;
  },
): Promise<WorkloadSnapshot> {
  if (
    typeof input.q !== "string" ||
    input.q.length > 4000 ||
    !day(input.from) ||
    !day(input.to) ||
    input.to < input.from ||
    Date.parse(input.to) - Date.parse(input.from) > 3660 * 86400000
  )
    throw new AppError(400, "validation_failed", "Choose a valid calendar period of at most ten years");
  return largeRead(db, () =>
    db.transaction(async () => {
      input.signal?.throwIfAborted();
      if (db.dialect === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      const ctx = await tickets.access.context(viewer);
      const visible = await tickets.access.visibleSpaceIds(viewer, ctx);
      const spaces = (
        (await db.prepare("SELECT id,name FROM spaces WHERE is_test=0 ORDER BY lower(name),id").all()) as Group[]
      ).filter(({ id }) => {
        if (ctx.deletedSpaces?.has(id) || (visible !== "all" && !visible.has(id))) return false;
        // management() applies the space policy and ignores partial grants. Protected
        // managers may read the roster even when only system admins may grant roles.
        const { rights, system } = tickets.access.management(ctx, id);
        return system || !!(rights.view?.length && (rights.delegate?.includes("all") || rights.grant?.includes("all")));
      });
      const projectId = input.spaceId;
      if (projectId !== undefined && !spaces.some((s) => s.id === projectId))
        throw new AppError(403, "forbidden", "Choose a managed space");
      const projectMembers = projectId
        ? [
            ...new Set(
              (await assignments(db, false, { personalInSpace: projectId }))
                .filter((g) => wholeSpace(g, projectId, ctx.policies.get(projectId)))
                .map((g) => g.subjectId)
                .filter((id): id is string => !!id),
            ),
          ]
        : undefined;
      const roster = await listYourDashPeople(
        db,
        viewer.yourspaceSubject ?? "",
        projectId ? "current" : "history",
        undefined,
        input.coreSpaceId,
        projectMembers,
      );
      if (!roster) throw new AppError(403, "forbidden", "A linked managed roster is required");
      const defaultNorm = (await db.prepare("SELECT default_norm FROM wip_settings WHERE id=1").get()) as
        | { default_norm: number }
        | undefined;
      const limits = new Set<string>(),
        each = jsonEach(db);
      const { schedules } = await planning(db);
      const teamsForCalendar = await scheduleTeams(
        db,
        roster.items.map((p) => p.id),
        schedules,
      );
      const result: WorkloadSnapshot = {
        version: 1,
        query: input.q,
        spaces,
        ...(projectId ? { spaceId: projectId } : {}),
        from: input.from,
        to: input.to,
        asOf: new Date().toISOString(),
        people: roster.items.map((p) => ({
          id: p.id,
          subject: p.subject,
          ...(input.workloadCapacity?.calendars?.[p.subject]
            ? { workCalendar: input.workloadCapacity.calendars[p.subject] }
            : {}),
          name: p.name,
          ...(schedules.length
            ? {
                calendarPeriods: calendarPeriods(
                  schedules,
                  p.id,
                  teamsForCalendar.get(p.id) ?? [],
                  input.workloadCapacity?.calendars?.[p.subject],
                ),
              }
            : {}),
          ...(p.spaceMemberships ? { spaceMemberships: p.spaceMemberships } : {}),
          ...(p.coreMembership ? { coreMembership: p.coreMembership } : {}),
          teams: p.teams,
          guilds: p.guilds,
          ...(p.membership ? { membership: p.membership } : {}),
          concurrentNorm: p.wipLimit ?? defaultNorm?.default_norm ?? null,
        })),
        items: [],
        absences: [],
        limits: [],
      };
      const tql = tqlService(db, tickets),
        selected = await tql.match(viewer, await tql.parse(input.q), { archived: "exclude", spaceId: projectId });
      const rosterIds = new Set(roster.items.map((p) => p.id));
      const selectedKeys = new Map<string, string>();
      const fieldRows = (await db
        .prepare(
          "SELECT tf.type_id,f.key,f.name,f.scale_id FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE f.kind='estimate' AND f.scale_id IS NOT NULL ORDER BY tf.position",
        )
        .all()) as { type_id: string; key: string; name: string; scale_id: string }[];
      const readRows = async (ids: string[]) =>
        (await db
          .prepare(
            `SELECT t.id,t.key,t.title,t.type_id,ty.key AS type_key,t.space_id,s.category,s.name AS status_name,s.waiting,t.start_date,t.end_date,t.field_values FROM tickets t JOIN ${each}(?) j ON j.value=t.id JOIN ticket_types ty ON ty.id=t.type_id JOIN scheme_statuses s ON s.id=t.status_id WHERE t.is_test=0 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND COALESCE(t.outcome,'')<>'cancelled' AND t.cancel_reason IS NULL AND NOT EXISTS(SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id) ORDER BY t.id`,
          )
          .all(JSON.stringify(ids))) as Row[];
      for (let offset = 0; offset < selected.ids.length; offset += workloadBatch) {
        input.signal?.throwIfAborted();
        const ids = selected.ids.slice(offset, offset + workloadBatch),
          access = await tickets.access.evaluateMany(viewer, ids, ctx);
        const masks = await tickets.access.maskedFieldsFor(new Map([...access].map(([id, a]) => [id, a.profiles])));
        const rows = await readRows(ids),
          readable = rows.filter((r) => access.get(r.id)?.level === "full");
        if (readable.length < rows.length) limits.add("TITLE_ONLY_EXCLUDED");
        const visibleIds = readable.map((r) => r.id),
          dims = await roadmapDimensions(db, tickets, viewer, visibleIds),
          risks = await absenceRisks(db, tickets, viewer, visibleIds);
        const assignments = visibleIds.length
          ? ((await db
              .prepare(
                `SELECT p.ticket_id,p.user_id,p.role FROM ticket_people p JOIN ${each}(?) j ON j.value=p.ticket_id WHERE p.role IN ('assignee','tester')`,
              )
              .all(JSON.stringify(visibleIds))) as { ticket_id: string; user_id: string; role: string }[])
          : [];
        const byTicket = new Map<string, { assignee: string[]; tester: string[] }>();
        for (const p of assignments) {
          const roles = byTicket.get(p.ticket_id) ?? { assignee: [], tester: [] };
          if (p.role === "assignee" || p.role === "tester") roles[p.role].push(p.user_id);
          byTicket.set(p.ticket_id, roles);
        }
        for (const row of readable) {
          if (row.type_id === ABSENCE_TYPE_ID) continue;
          selectedKeys.set(row.id, row.key);
          const mask = masks.get(row.id) ?? new Set<string>(),
            dimension = dims.get(row.id);
          const assignmentsMasked = mask.has("assignee") || mask.has("assignees"),
            reviewersMasked = mask.has("tester") || mask.has("reviewers");
          if (assignmentsMasked || reviewersMasked) limits.add("ASSIGNMENT_COVERAGE_INCOMPLETE");
          const roles = byTicket.get(row.id);
          const assigneeIds = assignmentsMasked ? [] : [...new Set(roles?.assignee)],
            reviewerIds = reviewersMasked ? [] : [...new Set(roles?.tester)];
          if ([...assigneeIds, ...reviewerIds].some((id) => !rosterIds.has(id))) limits.add("OUTSIDE_MANAGED_ROSTER");
          if (fieldRows.some((field) => field.type_id === row.type_id && mask.has(field.key)))
            limits.add("ESTIMATE_MASKED");
          const estimates = (dimension?.estimates ?? []).map((estimate) => ({
            field: estimate.fieldKey,
            label: estimate.label,
            scaleId: estimate.scaleId,
            unit: estimate.unit,
            minDays: estimate.minDays,
            maxDays: estimate.maxDays,
          }));
          result.items.push({
            key: row.key,
            title: row.title,
            typeId: row.type_id,
            typeKey: row.type_key,
            category: row.category,
            statusName: row.status_name,
            waiting: !!row.waiting,
            countsLoad: dimension?.countsLoad ?? false,
            startDate: mask.has("startDate") ? null : row.start_date,
            endDate: mask.has("endDate") ? null : row.end_date,
            datesMasked: mask.has("startDate") || mask.has("endDate"),
            assigneeIds,
            reviewerIds,
            assignmentsMasked,
            reviewersMasked,
            absenceRisk: !mask.has("startDate") && !mask.has("endDate") && !assignmentsMasked && risks.has(row.id),
            parents: dimension?.parent.map((p) => p.id) ?? [],
            predecessors: dimension?.predecessors ?? [],
            dependencyIncomplete: dimension?.dependencyIncomplete ?? true,
            estimates,
          });
        }
      }
      // Retain original bounds even outside the selected horizon. Completed is not cancelled:
      // manual workflow transitions never erase a recorded unavailability period.
      // A filtered epic still inherits risk from a readable child outside the
      // current work filter. Do not expose that child's key or private dates.
      const descendants = selectedKeys.size
        ? ((await db
            .prepare(
              `SELECT c.ancestor_id,c.descendant_id FROM ticket_closure c JOIN ${each}(?) j ON j.value=c.ancestor_id WHERE c.depth>0`,
            )
            .all(JSON.stringify([...selectedKeys.keys()]))) as { ancestor_id: string; descendant_id: string }[])
        : [];
      const descendantIds = [...new Set(descendants.map((row) => row.descendant_id))],
        riskIds = new Set<string>();
      for (let offset = 0; offset < descendantIds.length; offset += workloadBatch) {
        input.signal?.throwIfAborted();
        const ids = descendantIds.slice(offset, offset + workloadBatch),
          rights = await tickets.access.evaluateMany(viewer, ids, ctx);
        const masks = await tickets.access.maskedFieldsFor(new Map([...rights].map(([id, a]) => [id, a.profiles])));
        const readable = ids.filter(
          (id) =>
            rights.get(id)?.level === "full" &&
            !["startDate", "endDate", "assignee"].some((field) => masks.get(id)?.has(field)),
        );
        if (readable.length < ids.length) limits.add("RISK_COVERAGE_INCOMPLETE");
        for (const id of await absenceRisks(db, tickets, viewer, readable)) riskIds.add(id);
      }
      for (const row of descendants)
        if (riskIds.has(row.descendant_id)) {
          const parent = result.items.find((item) => item.key === selectedKeys.get(row.ancestor_id));
          if (parent) parent.absenceRisk = true;
        }
      let after = "";
      for (;;) {
        input.signal?.throwIfAborted();
        const rows = (await db
          .prepare(
            `SELECT DISTINCT t.id,t.key,t.start_date,t.end_date,t.field_values FROM tickets t JOIN ticket_people p ON p.ticket_id=t.id AND p.role='assignee' JOIN ${each}(?) j ON j.value=p.user_id WHERE t.type_id=? AND t.id>? AND t.is_test=0 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND COALESCE(t.outcome,'')<>'cancelled' AND t.cancel_reason IS NULL AND NOT EXISTS(SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id) ORDER BY t.id LIMIT 500`,
          )
          .all(JSON.stringify([...rosterIds]), ABSENCE_TYPE_ID, after)) as {
          id: string;
          key: string;
          start_date: string | null;
          end_date: string | null;
          field_values: string;
        }[];
        if (!rows.length) break;
        const rights = await tickets.access.evaluateMany(
            viewer,
            rows.map((r) => r.id),
            ctx,
          ),
          masks = await tickets.access.maskedFieldsFor(new Map([...rights].map(([id, a]) => [id, a.profiles])));
        const assignments = (await db
          .prepare(
            `SELECT ticket_id,user_id FROM ticket_people WHERE role='assignee' AND ticket_id IN(SELECT value FROM ${each}(?))`,
          )
          .all(JSON.stringify(rows.map((r) => r.id)))) as { ticket_id: string; user_id: string }[];
        for (const row of rows) {
          const mask = masks.get(row.id) ?? new Set<string>();
          if (
            rights.get(row.id)?.level !== "full" ||
            mask.has("startDate") ||
            mask.has("endDate") ||
            mask.has("assignee")
          ) {
            limits.add("ABSENCE_COVERAGE_INCOMPLETE");
            continue;
          }
          if (
            !row.start_date ||
            !row.end_date ||
            !day(row.start_date) ||
            !day(row.end_date) ||
            row.end_date < row.start_date
          ) {
            limits.add("ABSENCE_DATES_UNKNOWN");
            continue;
          }
          const values = JSON.parse(row.field_values || "{}") as Record<string, unknown>;
          const fields = input.workloadCapacity?.fields;
          const minute = (key: string | undefined) =>
            key &&
            !mask.has(key) &&
            typeof values[key] === "number" &&
            Number.isInteger(values[key]) &&
            Number(values[key]) >= 0 &&
            Number(values[key]) <= 1440
              ? Number(values[key])
              : undefined;
          let startMinute = minute(fields?.startMinute),
            endMinute = minute(fields?.endMinute);
          const substitute = fields?.substitute && !mask.has(fields.substitute) ? values[fields.substitute] : undefined;
          if (
            (fields?.startMinute && startMinute === undefined) ||
            (fields?.endMinute && endMinute === undefined) ||
            (row.start_date === row.end_date && (startMinute ?? 0) >= (endMinute ?? 1440))
          )
            limits.add("ABSENCE_CAPACITY_UNKNOWN");
          if (row.start_date === row.end_date && (startMinute ?? 0) >= (endMinute ?? 1440)) {
            startMinute = undefined;
            endMinute = undefined;
          }
          result.absences.push({
            ...(startMinute === undefined ? {} : { startMinute }),
            ...(endMinute === undefined ? {} : { endMinute }),
            ...(typeof substitute === "string" && rosterIds.has(substitute) ? { substituteId: substitute } : {}),
            key: row.key,
            personIds: [
              ...new Set(
                assignments.filter((p) => p.ticket_id === row.id && rosterIds.has(p.user_id)).map((p) => p.user_id),
              ),
            ],
            startDate: row.start_date,
            endDate: row.end_date,
          });
        }
        after = rows.at(-1)!.id;
        if (rows.length < 500) break;
      }
      result.limits = [...limits];
      return result;
    })(),
  );
}
