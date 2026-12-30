import { roadmapAvailability, type AvailabilityImpact } from "./roadmap-availability.js";
import { createHash } from "node:crypto";
import { placeholders } from "../ticket-types/common.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import { propagateRisks } from "./absence-risks.js";
import type { Ticket } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { notifier } from "../notifications/service.js";
import type { TicketService } from "../tickets/service.js";

export type RoadmapDateInput = {
  key: string;
  version: number;
  startDate: string | null;
  endDate: string | null;
  autoShift: boolean;
  /** When shifting a chain, preserve each previous gap, including on earlier moves. */
  preserveGaps?: boolean;
  /** Event markers chosen in the current view stay in place during automatic scheduling. */
  milestones?: string[];
};
export type RoadmapDateWarning = {
  code: "DEPENDENCY_CONFLICT" | "DEPENDENCY_UNAVAILABLE" | "ABSENCE_RISK" | "AVAILABILITY_UNAVAILABLE";
  key: string;
  relatedKey?: string;
};
export type Change = {
  key: string;
  version: number;
  before: { startDate: string | null; endDate: string | null };
  after: { startDate: string | null; endDate: string | null };
  reason: "requested" | "dependency";
  causedByKeys: string[];
};
type Receipt = { kind: "roadmap-dates"; snapshots: Change[] };
export const ROADMAP_SCHEDULE_LIMIT = 500;
const DAY = 86400000,
  LIMIT = ROADMAP_SCHEDULE_LIMIT,
  EDGE_LIMIT = 10000;
function date(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : null;
}
const format = (value: number) => {
  const text = new Date(value).toISOString().slice(0, 10);
  if (!/^\d{4}-/.test(text)) throw new AppError(422, "validation_failed", "Date outside supported range");
  return text;
};
const conflict = () => new AppError(409, "version_conflict", "The reviewed roadmap changed; preview again");

/** A bounded forward schedule. The journal stores server snapshots; the client never supplies undo values. */
export function roadmapDateService(db: Database, tickets: TicketService) {
  const prior = async (viewer: UserRow, id: string) =>
    (await db
      .prepare("SELECT fingerprint,result_keys FROM ticket_operations WHERE actor_id=? AND request_id=?")
      .get(viewer.id, id)) as { fingerprint: string; result_keys: string | null } | undefined;
  async function graphLock() {
    if ("dialect" in db && db.dialect === "postgres")
      await db.prepare("SELECT id FROM link_types WHERE key='blocks' ORDER BY id FOR UPDATE").all();
  }
  async function readable(viewer: UserRow, key: string) {
    const ticket = await tickets.get(viewer, key);
    if (ticket.key !== key) throw conflict();
    if (ticket.masked.some((field) => ["startDate", "endDate"].includes(field)))
      throw new AppError(403, "forbidden", "Dates are not available");
    return ticket;
  }
  async function writable(viewer: UserRow, changes: Change[]) {
    const loaded = [];
    for (const change of changes) {
      const item = await tickets.load(viewer, change.key);
      tickets.requireRight(item.acc, "dates");
      if (changes.length > 1) tickets.requireRight(item.acc, "bulk");
      await readable(viewer, change.key);
      loaded.push(item.row);
    }
    return loaded;
  }
  async function plan(viewer: UserRow, input: RoadmapDateInput) {
    await graphLock();
    const source = await readable(viewer, input.key);
    if (input.preserveGaps && !input.autoShift)
      throw new AppError(422, "validation_failed", "Preserving gaps requires automatic shift");
    if (source.version !== input.version) throw conflict();
    for (const value of [input.startDate, input.endDate])
      if (value !== null && date(value) === null) throw new AppError(422, "validation_failed", "Invalid calendar date");
    if (input.startDate && input.endDate && input.startDate > input.endDate)
      throw new AppError(422, "validation_failed", "End precedes start");
    const selected = new Map<string, Ticket>([[source.id, source]]),
      edges: { from: string; to: string }[] = [];
    if (input.autoShift) {
      if (!input.startDate || !input.endDate)
        throw new AppError(422, "validation_failed", "Autoshift requires both dates");
      for (const ticket of selected.values()) {
        const successors = (await db
          .prepare(
            `SELECT t.id,t.key FROM ticket_links l JOIN link_types k ON k.id=l.type_id
          JOIN tickets t ON t.id=l.to_id JOIN scheme_statuses s ON s.id=t.status_id
          WHERE l.from_id=? AND k.key='blocks' AND t.deleted_at IS NULL AND t.archived_at IS NULL AND s.category<>'done'
          ORDER BY t.id LIMIT ?`,
          )
          .all(ticket.id, LIMIT + 1)) as { id: string; key: string }[];
        if (successors.length > LIMIT)
          throw new AppError(422, "validation_failed", `Autoshift is limited to ${LIMIT} tasks`);
        for (const target of successors) {
          if (edges.length >= EDGE_LIMIT)
            throw new AppError(422, "validation_failed", "The dependent schedule has too many dependencies");
          edges.push({ from: ticket.id, to: target.id });
          if (selected.has(target.id)) continue;
          if (selected.size >= LIMIT)
            throw new AppError(422, "validation_failed", `Autoshift is limited to ${LIMIT} tasks`);
          try {
            selected.set(target.id, await readable(viewer, target.key));
          } catch {
            throw new AppError(403, "forbidden", "The dependent schedule is not fully available");
          }
        }
      }
    }
    // Every incoming dependency constrains the plan, including predecessors outside
    // the forward closure. They are read/locked, never moved or silently ignored.
    const boundaries = new Map<string, Ticket>();
    const boundaryEdges: { from: string; to: string }[] = [];
    if (input.autoShift)
      for (const ticket of selected.values()) {
        const predecessors = (await db
          .prepare(
            `SELECT t.id,t.key FROM ticket_links l JOIN link_types k ON k.id=l.type_id
        JOIN tickets t ON t.id=l.from_id WHERE l.to_id=? AND k.key='blocks'
        AND t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY t.id LIMIT ?`,
          )
          .all(ticket.id, LIMIT + 1)) as { id: string; key: string }[];
        if (predecessors.length > LIMIT)
          throw new AppError(422, "validation_failed", "Too many predecessor constraints");
        for (const predecessor of predecessors) {
          if (selected.has(predecessor.id)) continue;
          if (boundaries.size >= LIMIT && !boundaries.has(predecessor.id))
            throw new AppError(422, "validation_failed", "Too many predecessor constraints");
          if (!boundaries.has(predecessor.id))
            try {
              boundaries.set(predecessor.id, await readable(viewer, predecessor.key));
            } catch {
              throw new AppError(403, "forbidden", "The dependent schedule is not fully available");
            }
          boundaryEdges.push({ from: predecessor.id, to: ticket.id });
          if (boundaryEdges.length + edges.length > EDGE_LIMIT)
            throw new AppError(422, "validation_failed", "The dependent schedule has too many dependencies");
        }
      }
    const warnings: RoadmapDateWarning[] = [];
    const advisoryEdges: { from: string; to: string }[] = [];
    if (!input.autoShift) {
      const neighbors = (await db
        .prepare(
          `SELECT a.id AS from_id,b.id AS to_id,other.id,other.key
         FROM ticket_links l JOIN link_types k ON k.id=l.type_id
         JOIN tickets a ON a.id=l.from_id JOIN tickets b ON b.id=l.to_id
         JOIN tickets other ON other.id=CASE WHEN a.id=? THEN b.id ELSE a.id END
         JOIN scheme_statuses bs ON bs.id=b.status_id
         WHERE (a.id=? OR b.id=?) AND k.key='blocks'
         AND a.deleted_at IS NULL AND b.deleted_at IS NULL AND a.archived_at IS NULL AND b.archived_at IS NULL
         AND (b.id=? OR bs.category<>'done') ORDER BY l.id LIMIT ?`,
        )
        .all(source.id, source.id, source.id, source.id, LIMIT + 1)) as {
        from_id: string;
        to_id: string;
        id: string;
        key: string;
      }[];
      if (neighbors.length > LIMIT)
        throw new AppError(422, "validation_failed", "Too many dependency constraints to review");
      for (const neighbor of neighbors) {
        advisoryEdges.push({ from: neighbor.from_id, to: neighbor.to_id });
        let other = boundaries.get(neighbor.id);
        if (!other) {
          try {
            other = await readable(viewer, neighbor.key);
            boundaries.set(neighbor.id, other);
          } catch (error) {
            if (!(error instanceof AppError) || ![403, 404].includes(error.status)) throw error;
            warnings.push({ code: "DEPENDENCY_UNAVAILABLE", key: source.key });
            continue;
          }
        }
        const predecessorEnd = date(neighbor.from_id === source.id ? input.endDate : other.endDate);
        const successorStart = date(neighbor.to_id === source.id ? input.startDate : other.startDate);
        if (predecessorEnd === null || successorStart === null)
          warnings.push({ code: "DEPENDENCY_UNAVAILABLE", key: source.key, relatedKey: other.key });
        else if (successorStart <= predecessorEnd)
          warnings.push({ code: "DEPENDENCY_CONFLICT", key: source.key, relatedKey: other.key });
      }
    }
    const incoming = new Map([...selected.keys()].map((id) => [id, 0]));
    for (const edge of edges) incoming.set(edge.to, incoming.get(edge.to)! + 1);
    const ready = [...selected.keys()].filter((id) => incoming.get(id) === 0),
      order: string[] = [];
    while (ready.length) {
      const id = ready.shift()!;
      order.push(id);
      for (const edge of edges.filter((edge) => edge.from === id)) {
        incoming.set(edge.to, incoming.get(edge.to)! - 1);
        if (incoming.get(edge.to) === 0) ready.push(edge.to);
      }
    }
    if (order.length !== selected.size)
      throw new AppError(422, "validation_failed", "The dependent schedule contains a cycle");
    const dates = new Map(
      [...selected].map(([id, ticket]) => [id, { startDate: ticket.startDate, endDate: ticket.endDate }]),
    );
    dates.set(source.id, { startDate: input.startDate, endDate: input.endDate });
    const fixed = new Set(input.milestones ?? []);
    for (const id of order) {
      if (id === source.id) {
        const start = date(input.startDate);
        for (const edge of boundaryEdges.filter((edge) => edge.to === id)) {
          const end = date(boundaries.get(edge.from)!.endDate);
          if (end === null) throw new AppError(422, "validation_failed", "A predecessor has no planned end");
          if (start !== null && start <= end)
            throw new AppError(422, "validation_failed", "The source starts before an outside predecessor finishes");
        }
        continue;
      }
      const current = dates.get(id)!,
        start = date(current.startDate),
        end = date(current.endDate);
      if (start === null || end === null || end < start)
        throw new AppError(
          422,
          "validation_failed",
          "Autoshift requires valid dates throughout the dependent schedule",
        );
      // Only a predecessor inside the forward chain carries its former gap.
      // Other predecessors constrain the earliest possible start without moving.
      let required = input.preserveGaps ? -Infinity : start;
      for (const edge of [...edges, ...boundaryEdges]) {
        if (edge.to !== id) continue;
        const before = date(selected.get(edge.from)?.endDate ?? null);
        const after = date(dates.get(edge.from)?.endDate ?? boundaries.get(edge.from)?.endDate ?? null);
        if (after === null) throw new AppError(422, "validation_failed", "A predecessor has no planned end");
        const gap = input.preserveGaps && before !== null ? Math.max(0, start - before - DAY) : 0;
        required = Math.max(required, after + DAY + gap);
      }
      const task = selected.get(id)!;
      if (task.typeId === ABSENCE_TYPE_ID || fixed.has(task.key)) {
        for (const edge of [...edges, ...boundaryEdges].filter((e) => e.to === id)) {
          const until = date(dates.get(edge.from)?.endDate ?? boundaries.get(edge.from)?.endDate ?? null);
          if (until !== null && until >= start)
            warnings.push({
              code: "DEPENDENCY_CONFLICT",
              key: task.key,
              relatedKey: (selected.get(edge.from) ?? boundaries.get(edge.from))!.key,
            });
        }
      } else if (start !== required)
        dates.set(id, { startDate: format(required), endDate: format(end + required - start) });
    }
    const changes: Change[] = [];
    for (const id of order) {
      const ticket = selected.get(id)!,
        after = dates.get(id)!;
      if (id === source.id || after.startDate !== ticket.startDate || after.endDate !== ticket.endDate)
        changes.push({
          key: ticket.key,
          version: ticket.version,
          before: { startDate: ticket.startDate, endDate: ticket.endDate },
          after,
          reason: id === source.id ? "requested" : "dependency",
          causedByKeys:
            id === source.id
              ? []
              : [...edges, ...boundaryEdges]
                  .filter((edge) => edge.to === id)
                  .filter((edge) => {
                    const next = dates.get(edge.from)?.endDate ?? boundaries.get(edge.from)?.endDate ?? null;
                    return (
                      (input.preserveGaps && selected.has(edge.from) && next !== selected.get(edge.from)?.endDate) ||
                      date(next)! >= date(ticket.startDate)!
                    );
                  })
                  .map((edge) => (selected.get(edge.from) ?? boundaries.get(edge.from))!.key)
                  .sort(),
        });
    }
    const reviewed = [];
    for (const ticket of [...selected.values(), ...boundaries.values()]) {
      const loaded = await tickets.load(viewer, ticket.key);
      if (loaded.row.version !== ticket.version) throw conflict();
      reviewed.push(loaded.row);
    }
    await tickets.lockVersions(viewer, reviewed);
    const rows = await writable(viewer, changes);
    // Bind unchanged visited tasks and edges too; new dependencies or concurrent dates invalidate confirmation.
    const previewId = createHash("sha256")
      .update(
        JSON.stringify({
          input,
          visited: [...selected].map(([id, ticket]) => ({ id, version: ticket.version })),
          boundaries: [...boundaries].map(([id, ticket]) => ({ id, version: ticket.version })),
          edges,
          boundaryEdges,
          advisoryEdges,
          warnings,
          changes,
        }),
      )
      .digest("hex");
    return {
      changes,
      rows,
      previewId,
      warnings,
      riskTickets: [...selected.values(), ...boundaries.values()],
      riskEdges: [...edges, ...boundaryEdges, ...advisoryEdges],
    };
  }
  async function reviewedWarnings(viewer: UserRow, proposed: Awaited<ReturnType<typeof plan>>) {
    // Run after the canonical trial writes: availability is evaluated against proposed dates,
    // never used to reschedule work. Only fully readable, unmasked assignments/dates contribute.
    const ids = proposed.riskTickets.map((ticket) => ticket.id);
    const overlaps = (await db
      .prepare(
        `SELECT DISTINCT a.id,a.key,p.ticket_id AS target FROM ticket_people p
       JOIN tickets t ON t.id=p.ticket_id JOIN scheme_statuses s ON s.id=t.status_id
       JOIN ticket_people ap ON ap.user_id=p.user_id AND ap.role='assignee'
       JOIN tickets a ON a.id=ap.ticket_id AND a.type_id=?
       WHERE p.role='assignee' AND p.ticket_id IN (${placeholders(ids)}) AND t.type_id<>?
       AND t.archived_at IS NULL AND t.deleted_at IS NULL AND s.category<>'done'
       AND a.archived_at IS NULL AND a.deleted_at IS NULL AND a.cancel_reason IS NULL
       AND COALESCE(a.outcome,'')<>'cancelled' AND a.start_date<=t.end_date AND a.end_date>=t.start_date
       ORDER BY p.ticket_id,a.id LIMIT ?`,
      )
      .all(ABSENCE_TYPE_ID, ...ids, ABSENCE_TYPE_ID, EDGE_LIMIT + 1)) as { id: string; key: string; target: string }[];
    const unavailable = (await db
      .prepare(
        `SELECT DISTINCT p.ticket_id AS id FROM ticket_people p JOIN users u ON u.id=p.user_id
       JOIN tickets t ON t.id=p.ticket_id JOIN scheme_statuses s ON s.id=t.status_id
       WHERE p.role='assignee' AND p.ticket_id IN (${placeholders(ids)}) AND u.deactivated_at IS NOT NULL
       AND t.archived_at IS NULL AND t.deleted_at IS NULL AND t.type_id<>? AND s.category<>'done' `,
      )
      .all(...ids, ABSENCE_TYPE_ID)) as { id: string }[];
    const warnings = [...proposed.warnings];
    if (overlaps.length > EDGE_LIMIT)
      warnings.push({ code: "AVAILABILITY_UNAVAILABLE", key: proposed.changes[0]!.key });
    else if (overlaps.length || unavailable.length) {
      const visible = new Set<string>();
      const checked = new Map<string, boolean>();
      const canUse = async (id: string, key: string) => {
        if (checked.has(id)) return checked.get(id)!;
        let allowed = false;
        try {
          const ticket = await tickets.get(viewer, key);
          allowed =
            ticket.key === key &&
            !ticket.masked.some((field) => ["startDate", "endDate", "assignee", "assignees"].includes(field));
        } catch (error) {
          if (!(error instanceof AppError) || ![403, 404].includes(error.status)) throw error;
        }
        checked.set(id, allowed);
        return allowed;
      };
      for (const ticket of proposed.riskTickets) if (await canUse(ticket.id, ticket.key)) visible.add(ticket.id);
      for (const absence of overlaps) if (await canUse(absence.id, absence.key)) visible.add(absence.id);
      const risks = propagateRisks(
        overlaps.map((row) => ({ source: row.id, target: row.target })),
        proposed.riskEdges.map((edge) => ({ source: edge.from, target: edge.to })),
        visible,
      );
      const unavailableRisks = propagateRisks(
        unavailable.map((row) => ({ source: row.id, target: row.id })),
        proposed.riskEdges.map((edge) => ({ source: edge.from, target: edge.to })),
        visible,
      );
      for (const ticket of proposed.riskTickets) {
        if (!proposed.changes.some((change) => change.key === ticket.key)) continue;
        if (risks.has(ticket.id)) warnings.push({ code: "ABSENCE_RISK", key: ticket.key });
        if (unavailableRisks.has(ticket.id)) warnings.push({ code: "AVAILABILITY_UNAVAILABLE", key: ticket.key });
      }
    }
    const availability = await roadmapAvailability(
      db,
      tickets,
      viewer,
      proposed.changes.map((change) => change.key),
    );
    const availabilityIds = new Map(proposed.riskTickets.map((ticket) => [ticket.key, ticket.id]));
    const visibleIds = new Set(availabilityIds.values());
    for (const [state, code] of [
      ["absence-risk", "ABSENCE_RISK"],
      ["unavailable", "AVAILABILITY_UNAVAILABLE"],
    ] as const) {
      const affected = propagateRisks(
        availability.impacts
          .filter((impact) => impact.state === state)
          .map((impact) => ({ source: availabilityIds.get(impact.key)!, target: availabilityIds.get(impact.key)! })),
        proposed.riskEdges.map((edge) => ({ source: edge.from, target: edge.to })),
        visibleIds,
      );
      for (const change of proposed.changes)
        if (
          affected.has(availabilityIds.get(change.key)!) &&
          !warnings.some((w) => w.code === code && w.key === change.key)
        )
          warnings.push({ code, key: change.key });
    }
    const unique = [...new Map(warnings.map((warning) => [JSON.stringify(warning), warning])).values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
    const previewId = createHash("sha256")
      .update(JSON.stringify({ plan: proposed.previewId, warnings: unique, availability }))
      .digest("hex");
    return { previewId, warnings: unique, availability: availability.impacts };
  }
  async function applyChanges(viewer: UserRow, changes: Change[]) {
    const rows = await writable(viewer, changes);
    await tickets.lockVersions(viewer, rows);
    const items: Ticket[] = [];
    for (const change of changes) {
      if (rows.find((row) => row.key === change.key)?.version !== change.version) throw conflict();
      // Roll-ups can touch later parents; use the current version after locking the reviewed versions.
      const current = await tickets.get(viewer, change.key);
      items.push(await tickets.update(viewer, change.key, { version: current.version, ...change.after }));
    }
    return items;
  }
  async function remember(viewer: UserRow, id: string, fingerprint: string, snapshots: Change[]) {
    await db
      .prepare(
        "INSERT INTO ticket_operations(actor_id,request_id,fingerprint,result_key,result_keys) VALUES(?,?,?,?,?)",
      )
      .run(viewer.id, id, fingerprint, snapshots[0]!.key, JSON.stringify({ kind: "roadmap-dates", snapshots }));
  }
  return {
    async preview(viewer: UserRow, input: RoadmapDateInput) {
      const rollback = new Error("roadmap preview rollback");
      let result:
        | { previewId: string; changes: Change[]; warnings: RoadmapDateWarning[]; availability: AvailabilityImpact[] }
        | undefined;
      try {
        await notifier(db).scope(async () =>
          db.transaction(async () => {
            const proposed = await plan(viewer, input);
            await applyChanges(viewer, proposed.changes);
            result = { ...(await reviewedWarnings(viewer, proposed)), changes: proposed.changes };
            throw rollback;
          })(),
        );
      } catch (error) {
        if (error !== rollback) throw error;
      }
      return result!;
    },
    async apply(viewer: UserRow, input: RoadmapDateInput, previewId: string, requestId: string) {
      return db.transaction(async () => {
        await graphLock();
        const fingerprint = JSON.stringify({ operation: "roadmap-dates", input, previewId }),
          saved = await prior(viewer, requestId);
        if (saved) {
          if (saved.fingerprint !== fingerprint || !saved.result_keys) throw conflict();
          const receipt = JSON.parse(saved.result_keys) as Receipt;
          await writable(viewer, receipt.snapshots);
          return {
            operationId: requestId,
            undoAvailable: !(await prior(viewer, "undo:" + requestId)),
            items: await Promise.all(receipt.snapshots.map((snapshot) => tickets.get(viewer, snapshot.key))),
          };
        }
        const proposed = await plan(viewer, input);
        await applyChanges(viewer, proposed.changes);
        if ((await reviewedWarnings(viewer, proposed)).previewId !== previewId) throw conflict();
        const items: Ticket[] = [];
        for (const change of proposed.changes) items.push(await tickets.get(viewer, change.key));
        const snapshots = proposed.changes.map((change) => ({
          ...change,
          version: items.find((item) => item.key === change.key)!.version,
        }));
        await remember(viewer, requestId, fingerprint, snapshots);
        return { items, operationId: requestId, undoAvailable: true };
      })();
    },
    async undo(viewer: UserRow, requestId: string) {
      return db.transaction(async () => {
        await graphLock();
        const saved = await prior(viewer, requestId);
        if (!saved?.result_keys || !saved.fingerprint.startsWith('{"operation":"roadmap-dates",'))
          throw new AppError(404, "not_found", "Roadmap operation not found");
        const receipt = JSON.parse(saved.result_keys) as Receipt;
        await writable(viewer, receipt.snapshots);
        if (await prior(viewer, "undo:" + requestId))
          return { items: await Promise.all(receipt.snapshots.map((snapshot) => tickets.get(viewer, snapshot.key))) };
        const reverse = receipt.snapshots.map((snapshot) => ({ ...snapshot, after: snapshot.before }));
        await applyChanges(viewer, reverse);
        await remember(viewer, "undo:" + requestId, JSON.stringify({ operation: "roadmap-undo", requestId }), reverse);
        return { items: await Promise.all(receipt.snapshots.map((snapshot) => tickets.get(viewer, snapshot.key))) };
      })();
    },
  };
}
