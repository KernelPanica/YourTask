import type { BoardCreationLane, BoardFilter, Ticket, TicketPatch } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

export function laneMismatch(): never {
  throw new AppError(422, "board_create_lane_mismatch", "The card cannot be placed in the selected lane");
}

export function filterForLane(lane: BoardCreationLane | undefined, filters: BoardFilter[]) {
  if (lane?.mode !== "filter") return undefined;
  return filters.find((f) => f.id === lane.value) ?? laneMismatch();
}

/** Project only the selected dimension, never the other settings of an example card. */
export async function lanePatch(
  db: Database,
  ticket: Ticket,
  { mode, value }: BoardCreationLane,
): Promise<Omit<TicketPatch, "version"> | undefined> {
  if (mode === "filter" || mode === "none" || mode === "team" || mode === "parent") return;
  if (mode === "tags") return { tags: value ? [...new Set([...ticket.tags, value])] : [] };
  if (mode === "assignee") return { people: { assigneeIds: value ? [value] : [] } };
  const field = mode === "shared" ? "involvedTeams" : mode.startsWith("field:") ? mode.slice(6) : mode;
  if (ticket.masked.includes(field)) laneMismatch();
  if (mode.startsWith("field:")) {
    // A user-defined lane must be an actual custom dimension of the selected type.
    if (
      ["team", "stream", "involvedTeams"].includes(field) ||
      !(await db
        .prepare(
          `SELECT 1 FROM ticket_fields f JOIN ticket_type_fields tf ON tf.field_id=f.id
        WHERE tf.type_id=? AND f.key=? AND f.kind='dimension'`,
        )
        .get(ticket.typeId, field))
    )
      laneMismatch();
  }
  const current = ticket.values[field];
  if (mode === "shared" && (!value || ticket.values.team)) laneMismatch();
  if (value === null && current == null) return;
  const next = value && Array.isArray(current) ? [...new Set([...current, value])] : value;
  return { values: { [field]: next } };
}

/** Check the final projection after templates, automation and status changes. */
export function matchesLane(ticket: Ticket, { mode, value }: BoardCreationLane, firstFilter?: string) {
  const shared =
    !ticket.values.team && Array.isArray(ticket.values.involvedTeams) && ticket.values.involvedTeams.length > 0;
  if (mode === "shared") return shared;
  if (["none", "team", "parent"].includes(mode) && shared) return false;
  if (mode === "filter") return firstFilter === value;
  if (firstFilter) return false;
  if (mode === "none") return value === null;
  if (mode === "parent")
    return value === null
      ? !ticket.relations.parents.length
      : ticket.relations.parents.some((p) => p.available && p.key === value);
  if (mode === "assignee")
    return value === null ? !ticket.people.assignees.length : ticket.people.assignees.some((p) => p.id === value);
  if (mode === "tags") return value === null ? !ticket.tags.length : ticket.tags.includes(value);
  const key = mode.startsWith("field:") ? mode.slice(6) : mode;
  if (ticket.masked.includes(key)) return false;
  const actual = ticket.values[key];
  return Array.isArray(actual)
    ? value === null
      ? !actual.length
      : actual.includes(value)
    : (actual ?? null) === value;
}
