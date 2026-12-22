import { CANCELLED_OUTCOME, canTransition, cancelTarget } from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { isAbsenceType } from "./absence.js";
import { assertTicketRequirements } from "./ticket-requirements.js";

import type { TicketMutation } from "./ticket-mutation.js";

/** Status progression and cancellation share the same workflow and rework restrictions. */
export function ticketWorkflow(db: Database, access: ReturnType<typeof accessService>, mutation: TicketMutation) {
  const { load, checkVersion, requireRight, snapshot, schemeFor, bump, get } = mutation;
  return {
    async transition(
      viewer: UserRow,
      keyOrId: string,
      input: { version: number; statusId: string; outcome?: string; wipOverride?: { reason: string } },
    ) {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "status");
      await checkVersion(viewer, current, input.version);
      if (current.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      const scheme = await schemeFor(viewer, current);
      const target = scheme.statuses.find((status) => status.id === input.statusId);
      if (!target) {
        throw new AppError(400, "validation_failed", "The status is not in this type's scheme", [
          { field: "statusId", message: "unknown status" },
        ]);
      }
      if (isAbsenceType(current.type_id) && target.category === "in_progress") {
        throw new AppError(422, "transition_blocked", "Absences cannot be in progress");
      }
      const managed = (await db
        .prepare("SELECT feature_id, fix_state FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL")
        .get(current.id)) as { feature_id: string; fix_state: string } | undefined;
      const currentStatus = scheme.statuses.find((status) => status.id === current.status_id);
      const hasTestBugs = Boolean(
        await db.prepare("SELECT 1 FROM ticket_rework WHERE feature_id = ? LIMIT 1").get(current.id),
      );
      if (
        (managed || hasTestBugs) &&
        currentStatus?.name === "Test" &&
        scheme.statuses.indexOf(target) < scheme.statuses.indexOf(currentStatus)
      ) {
        throw new AppError(422, "transition_blocked", "Use the rework actions while keeping the bug in Test", [
          { field: "statusId", message: "rework stays in Test" },
        ]);
      }
      if (managed && target.category === "done" && input.outcome === "fixed") {
        const tester = (await snapshot(current)).people.tester;
        if ((tester?.id !== viewer.id && viewer.role !== "superadmin") || managed.fix_state !== "waiting_review") {
          throw new AppError(403, "forbidden", "The tester must verify the submitted fix before closing this bug");
        }
      }
      if (managed && target.category === "done" && input.outcome !== "fixed") {
        throw new AppError(403, "forbidden", "Use the feature owner's decision to close this test bug without a fix");
      }
      if (!canTransition(scheme, current.status_id, target.id)) {
        const from = scheme.statuses.find((status) => status.id === current.status_id);
        throw new AppError(
          422,
          "transition_blocked",
          `In this scheme you can move from "${from?.name}" only to the next status or back`,
          [{ field: "statusId", message: "strict order" }],
        );
      }
      if (target.category === "done") {
        if (!input.outcome || !target.outcomes.includes(input.outcome)) {
          throw new AppError(400, "validation_failed", "Choose an outcome", [
            { field: "outcome", message: `one of: ${target.outcomes.join(", ")}` },
          ]);
        }
        if (input.outcome === CANCELLED_OUTCOME) {
          throw new AppError(400, "validation_failed", "Cancel the ticket with a reason instead", [
            { field: "outcome", message: "use the cancel action" },
          ]);
        }
        const linkedManaged = (await db
          .prepare(
            `SELECT b.id, b.key FROM ticket_rework r JOIN tickets b ON b.id=r.ticket_id
           JOIN scheme_statuses s ON s.id=b.status_id
           WHERE r.feature_id=? AND b.deleted_at IS NULL AND s.category<>'done'
           AND (r.decision IS NULL OR r.decision='before_acceptance')`,
          )
          .all(current.id)) as { id: string; key: string }[];
        if (linkedManaged.length) {
          const seen = await access.evaluateMany(
            viewer,
            linkedManaged.map(({ id }) => id),
          );
          const keys = linkedManaged.filter(({ id }) => seen.get(id)?.level !== "none").map(({ key }) => key);
          const hidden = linkedManaged.length - keys.length;
          const reason = `Resolve blocking bugs: ${keys.join(", ")}${hidden ? ` (${hidden} unavailable)` : ""}`;
          throw new AppError(422, "transition_blocked", reason, [{ field: "no_blocking_bugs", message: reason }]);
        }
      }
      await assertTicketRequirements(
        db,
        access,
        target,
        { ...(await snapshot(current)), outcome: input.outcome ?? null },
        viewer,
      );
      await bump(
        current,
        viewer,
        [
          ["status_id", target.id],
          ["outcome", target.category === "done" ? input.outcome : null],
          ["cancel_reason", null],
          ...(target.id !== current.status_id ? ([["status_changed_at", Date.now()]] as [string, unknown][]) : []),
        ],
        undefined,
        input.wipOverride?.reason,
      );
      return await get(viewer, current.id);
    },

    /** Отмена из любого статуса: в Done с исходом «отменено» и обязательной причиной (R-2.10). */
    async cancel(viewer: UserRow, keyOrId: string, input: { version: number; reason: string }) {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "status");
      await checkVersion(viewer, current, input.version);
      if (current.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      if (
        await db.prepare("SELECT 1 FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL").get(current.id)
      ) {
        throw new AppError(403, "forbidden", "Use the feature owner's decision to close this test bug");
      }
      const reason = input.reason.trim();
      if (!reason) {
        throw new AppError(400, "validation_failed", "Say why the ticket is cancelled", [
          { field: "reason", message: "a reason is required" },
        ]);
      }
      const target = cancelTarget(await schemeFor(viewer, current));
      if (!target) throw new AppError(409, "conflict", "The scheme has no status for cancelling");
      await bump(current, viewer, [
        ["status_id", target.id],
        ["outcome", CANCELLED_OUTCOME],
        ["cancel_reason", isAbsenceType(current.type_id) ? "Отсутствие отменено" : reason],
        ...(target.id !== current.status_id ? ([["status_changed_at", Date.now()]] as [string, unknown][]) : []),
      ]);
      return await get(viewer, current.id);
    },
  };
}
