import type { TicketPatch } from "@yourtask/contracts";
import { AppError } from "../errors.js";
import type { TicketRow } from "./ticket-row.js";

export type BasicPatch = Pick<TicketPatch, "title" | "description" | "priority">;
export type BasicChange = { field: "title" | "description" | "priority"; before: string; after: string };

export function rejectFrozenRequirements(): never {
  throw new AppError(
    409,
    "conflict",
    "Requirements are frozen in this status. Use Change requirements and provide a reason.",
    [{ field: "description", message: "requirements are frozen" }],
  );
}

/** Shared normalization and change detection for ordinary edits and bot previews. */
export function basicEdits(
  current: Pick<TicketRow, "title" | "description" | "priority">,
  patch: BasicPatch,
  frozen: boolean | undefined,
): { diff: BasicChange[]; sets: [string, unknown][] } {
  const diff: BasicChange[] = [];
  const sets: [string, unknown][] = [];
  const add = (field: BasicChange["field"], after: string) => {
    sets.push([field, after]);
    if (current[field] !== after) diff.push({ field, before: current[field], after });
  };
  if (patch.title !== undefined) add("title", patch.title.trim());
  if (patch.description !== undefined) {
    if (frozen && patch.description !== current.description) rejectFrozenRequirements();
    add("description", patch.description);
  }
  if (patch.priority !== undefined) add("priority", patch.priority);
  return { diff, sets };
}
