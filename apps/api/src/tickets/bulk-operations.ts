import {
  atomicPackageResult,
  type ConsolidationPackageResult,
  type BulkEditInput,
  type Ticket,
} from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import type { TicketService } from "./service.js";

type Snapshot = { key: string; version: number; priority?: Ticket["priority"]; assigneeIds?: string[] };
type Receipt = { kind: "bulk-edit"; undoAvailable: boolean; snapshots: Snapshot[] };
type Operation = { fingerprint: string; result_keys: string | null };

/** Receipts share the existing actor-scoped operation journal; no client-supplied before values are trusted. */
export function bulkOperationService(db: Database, tickets: TicketService) {
  const previous = async (viewer: UserRow, id: string) =>
    (await db
      .prepare("SELECT fingerprint,result_keys FROM ticket_operations WHERE actor_id = ? AND request_id = ?")
      .get(viewer.id, id)) as Operation | undefined;
  async function load(viewer: UserRow, snapshots: Snapshot[]) {
    const result = [];
    for (const snapshot of snapshots) {
      const item = await tickets.load(viewer, snapshot.key);
      tickets.requireRight(item.acc, "bulk");
      tickets.requireRight(item.acc, "edit");
      if (snapshot.assigneeIds) tickets.requireRight(item.acc, "assign");
      if (item.row.key !== snapshot.key)
        throw new AppError(409, "conflict", "A batch ticket was merged; review its survivor before editing");
      result.push(item);
    }
    return result;
  }
  const service = {
    async apply(viewer: UserRow, requestId: string, input: BulkEditInput) {
      return await db.transaction(async () => {
        if (!input.versions)
          throw new AppError(400, "validation_failed", "Undoable bulk edits require reviewed versions");
        const fingerprint = JSON.stringify({ operation: "bulk-edit", ...input });
        const saved = await previous(viewer, requestId);
        if (saved) {
          if (saved.fingerprint !== fingerprint || !saved.result_keys)
            throw new AppError(409, "conflict", "Request id was used for another operation");
          const receipt = JSON.parse(saved.result_keys) as Receipt;
          await load(viewer, receipt.snapshots);
          const items = [];
          for (const snapshot of receipt.snapshots) items.push(await tickets.get(viewer, snapshot.key));
          return { items, operationId: requestId, undoAvailable: receipt.undoAvailable };
        }
        const before = [];
        const seen = new Set<string>();
        for (const key of input.keys) {
          const ticket = await tickets.get(viewer, key);
          if (ticket.key !== key.toUpperCase())
            throw new AppError(409, "conflict", "A batch key was redirected; review its survivor before editing");
          if (input.versions[ticket.key] !== ticket.version)
            throw new AppError(
              409,
              "version_conflict",
              "A batch ticket changed since preview; refresh and review again",
            );
          if (!seen.has(ticket.id)) {
            before.push(ticket);
            seen.add(ticket.id);
          }
        }
        const items = await tickets.bulk(viewer, input);
        // Status reversal can require a different workflow, mandatory fields or acceptance.
        // Offer undo only for fields restored by the canonical editor with no workflow bypass.
        const undoAvailable =
          !input.status &&
          !input.outcome &&
          !input.values &&
          !input.watcherIds &&
          before.every((ticket) => !ticket.masked.length) &&
          Boolean(input.priority || input.assigneeIds);
        const receipt: Receipt = {
          kind: "bulk-edit",
          undoAvailable,
          snapshots: before.map((ticket) => ({
            key: ticket.key,
            version: items.find((item) => item.key === ticket.key)!.version,
            ...(input.priority ? { priority: ticket.priority } : {}),
            ...(input.assigneeIds ? { assigneeIds: ticket.people.assignees.map((person) => person.id) } : {}),
          })),
        };
        await db
          .prepare(
            "INSERT INTO ticket_operations (actor_id,request_id,fingerprint,result_key,result_keys) VALUES (?,?,?,?,?)",
          )
          .run(viewer.id, requestId, fingerprint, items[0]!.key, JSON.stringify(receipt));
        return { items, operationId: requestId, undoAvailable };
      })();
    },
    async undo(viewer: UserRow, requestId: string) {
      return await db.transaction(async () => {
        const saved = await previous(viewer, requestId);
        if (!saved?.result_keys || !saved.fingerprint.startsWith('{"operation":"bulk-edit",'))
          throw new AppError(404, "not_found", "Bulk edit operation not found");
        const receipt = JSON.parse(saved.result_keys) as Receipt;
        if (!receipt.undoAvailable)
          throw new AppError(409, "conflict", "This operation requires manual recovery through its workflow");
        const selection = await load(viewer, receipt.snapshots);
        const undone = await previous(viewer, `undo:${requestId}`);
        if (undone) {
          const items = [];
          for (const snapshot of receipt.snapshots) items.push(await tickets.get(viewer, snapshot.key));
          return { items };
        }
        for (const [index, item] of selection.entries()) {
          if (item.row.version !== receipt.snapshots[index]!.version)
            throw new AppError(
              409,
              "version_conflict",
              "A batch ticket changed; review its history and recover manually",
            );
        }
        await tickets.lockVersions(
          viewer,
          selection.map((item) => item.row),
        );
        const items = [];
        for (const snapshot of receipt.snapshots)
          items.push(
            await tickets.update(viewer, snapshot.key, {
              version: snapshot.version,
              ...(snapshot.priority ? { priority: snapshot.priority } : {}),
              ...(snapshot.assigneeIds ? { people: { assigneeIds: snapshot.assigneeIds } } : {}),
            }),
          );
        await db
          .prepare(
            "INSERT INTO ticket_operations (actor_id,request_id,fingerprint,result_key,result_keys) VALUES (?,?,?,?,?)",
          )
          .run(
            viewer.id,
            `undo:${requestId}`,
            JSON.stringify({ operation: "bulk-undo", requestId }),
            items[0]!.key,
            JSON.stringify(items.map((item) => item.key)),
          );
        return { items };
      })();
    },
  };
  async function rejected(
    viewer: UserRow,
    keys: string[],
    versions: Record<string, number>,
    error: unknown,
    phase: "confirm" | "undo",
  ): Promise<never> {
    if (!(error instanceof AppError) || !keys.length) throw error;
    const conflicts: ConsolidationPackageResult["conflicts"] = [];
    try {
      const actor = (await db.prepare("SELECT role,deactivated_at,is_test FROM users WHERE id=?").get(viewer.id)) as
        | { role: string; deactivated_at: number | null; is_test: number }
        | undefined;
      if (!actor || actor.deactivated_at || actor.role !== viewer.role || Boolean(actor.is_test) !== viewer.isTest)
        throw error;
      for (const key of [...new Set(keys)]) {
        const ticket = await tickets.get(viewer, key);
        if (ticket.key !== key.toUpperCase() || !ticket.permissions.bulk || ticket.masked.length) throw error;
        if (versions[ticket.key] !== undefined && ticket.version !== versions[ticket.key])
          conflicts.push({ key: ticket.key, code: "version_conflict", fields: ["version"] });
      }
    } catch {
      throw error;
    }
    const fields = [...new Set((error.errors ?? []).map((issue) => issue.field))];
    const known = (error.errors ?? []).map((issue) => issue.message).filter((message) => keys.includes(message));
    if (known.length) for (const key of [...new Set(known)]) conflicts.push({ key, code: error.code, fields });
    else conflicts.push({ code: error.code, fields });
    throw new AppError(error.status, error.code, error.message, error.errors, {
      ...error.extensions,
      packageResult: atomicPackageResult({
        phase,
        outcome: "rejected",
        keys: keys.map((key) => key.toUpperCase()),
        conflicts,
      }),
    });
  }
  return {
    async apply(viewer: UserRow, requestId: string, input: BulkEditInput) {
      try {
        const applied = await service.apply(viewer, requestId, input);
        const undone = Boolean(await previous(viewer, `undo:${requestId}`));
        return {
          ...applied,
          undoAvailable: applied.undoAvailable && !undone,
          packageResult: atomicPackageResult({
            phase: "confirm",
            outcome: undone ? "undone" : "applied",
            keys: input.keys.map((key) => key.toUpperCase()),
          }),
        };
      } catch (error) {
        return rejected(viewer, input.keys, input.versions ?? {}, error, "confirm");
      }
    },
    async undo(viewer: UserRow, requestId: string) {
      const saved = await previous(viewer, requestId);
      const receipt =
        saved?.fingerprint.startsWith('{"operation":"bulk-edit",') && saved.result_keys
          ? (JSON.parse(saved.result_keys) as Receipt)
          : undefined;
      try {
        return {
          ...(await service.undo(viewer, requestId)),
          packageResult: atomicPackageResult({
            phase: "undo",
            outcome: "undone",
            keys: receipt?.snapshots.map((row) => row.key) ?? [],
          }),
        };
      } catch (error) {
        return rejected(
          viewer,
          receipt?.snapshots.map((row) => row.key) ?? [],
          Object.fromEntries(receipt?.snapshots.map((row) => [row.key, row.version]) ?? []),
          error,
          "undo",
        );
      }
    },
  };
}
