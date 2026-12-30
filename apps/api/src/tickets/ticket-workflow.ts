import {
  CANCELLED_OUTCOME,
  canTransition,
  cancelTarget,
  cancellationRequirements,
  type TransitionReadiness,
  type WorkflowStatus,
  type StatusScheme,
} from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { isAbsenceType } from "./absence.js";
import { assertTicketRequirements } from "./ticket-requirements.js";

import type { TicketRow } from "./ticket-row.js";
import { conditionalTargets } from "./workflow-conditions.js";
import { workflowSchemeBindings } from "./workflow-bindings.js";
import type { TicketMutation } from "./ticket-mutation.js";

/** Status progression and cancellation share the same workflow and rework restrictions. */
export function ticketWorkflow(db: Database, access: ReturnType<typeof accessService>, mutation: TicketMutation) {
  const { load, checkVersion, requireRight, snapshot, schemeFor, bump, get } = mutation;

  // Both hints and writes use this check. Read card-wide facts once even for a long scheme.
  async function entryCheck(viewer: UserRow, current: TicketRow, scheme: StatusScheme, masked?: readonly string[]) {
    const ticket = await snapshot(current);
    const resolveConditions = await conditionalTargets(db, ticket);
    let linkedManaged: { id: string; key: string }[] | undefined;
    const managed = (await db
      .prepare("SELECT feature_id, fix_state FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL")
      .get(current.id)) as { feature_id: string; fix_state: string } | undefined;
    const currentStatus = scheme.statuses.find((status) => status.id === current.status_id);
    const hasTestBugs = Boolean(
      await db.prepare("SELECT 1 FROM ticket_rework WHERE feature_id = ? LIMIT 1").get(current.id),
    );
    const reviewId =
      managed || hasTestBugs
        ? (await workflowSchemeBindings(db, current.type_id, current.space_id)).statuses.review
        : null;

    return async (target: WorkflowStatus, outcome?: string) => {
      if (isAbsenceType(current.type_id) && target.category === "in_progress") {
        throw new AppError(422, "transition_blocked", "Absences cannot be in progress");
      }
      if (
        currentStatus &&
        currentStatus.id === reviewId &&
        scheme.statuses.indexOf(target) < scheme.statuses.indexOf(currentStatus)
      ) {
        throw new AppError(422, "transition_blocked", "Use the rework actions during review", [
          { field: "rework_test", message: "The current review status is preserved during rework" },
        ]);
      }
      if (managed && target.category === "done" && outcome === "fixed") {
        const people = ticket.people;
        const reviewers = people.reviewers ?? (people.tester ? [people.tester] : []);
        if (
          (!reviewers.some((person) => person.id === viewer.id) && viewer.role !== "superadmin") ||
          managed.fix_state !== "waiting_review"
        ) {
          throw new AppError(403, "forbidden", "The tester must verify the submitted fix before closing this bug", [
            managed.fix_state !== "waiting_review"
              ? { field: "rework_submission", message: "Submit the fix for review first" }
              : { field: "rework_tester", message: "Verification by an assigned reviewer is required" },
          ]);
        }
      }
      if (managed && target.category === "done" && outcome !== "fixed") {
        throw new AppError(403, "forbidden", "Use the feature owner's decision to close this test bug without a fix", [
          { field: "rework_owner", message: "The feature owner must approve closing without a fix" },
        ]);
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
        if (!outcome || !target.outcomes.includes(outcome)) {
          throw new AppError(400, "validation_failed", "Choose an outcome", [
            { field: "outcome", message: `one of: ${target.outcomes.join(", ")}` },
          ]);
        }
        if (outcome === CANCELLED_OUTCOME) {
          throw new AppError(400, "validation_failed", "Cancel the ticket with a reason instead", [
            { field: "outcome", message: "use the cancel action" },
          ]);
        }
        linkedManaged ??= (await db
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
      await assertTicketRequirements(db, access, target, { ...ticket, outcome: outcome ?? null }, viewer, {
        resolvedTarget: resolveConditions(target),
        masked,
      });
    };
  }
  return {
    async readiness(viewer: UserRow, keyOrId: string): Promise<TransitionReadiness> {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "status");
      if (current.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      const scheme = await schemeFor(viewer, current);
      const masked = [...(await access.maskedFields(acc.profiles))];
      const check = await entryCheck(viewer, current, scheme, masked);
      const choices: TransitionReadiness["choices"] = [];
      for (const target of scheme.statuses) {
        if (!canTransition(scheme, current.status_id, target.id)) continue;
        const outcomes =
          target.category === "done" ? target.outcomes.filter((item) => item !== CANCELLED_OUTCOME) : [undefined];
        for (const outcome of outcomes) {
          let blockers: string[] = [];
          try {
            await check(target, outcome);
          } catch (error) {
            if (!(error instanceof AppError) || (error.code !== "transition_blocked" && error.code !== "forbidden"))
              throw error;
            // Never return human-readable backend errors, hidden field names or related ticket keys here.
            blockers = [...new Set(error.errors?.map(({ field }) => field))];
            if (!blockers.length) blockers.push("unavailable");
          }
          choices.push({ statusId: target.id, ...(outcome ? { outcome } : {}), blockers });
        }
      }
      return { version: current.version, statusId: current.status_id, choices };
    },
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
      const check = await entryCheck(viewer, current, scheme);
      await check(target, input.outcome);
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

    /** Separate, permissioned exit. No client-supplied outcome or list of omissions. */
    async cancel(viewer: UserRow, keyOrId: string, input: { version: number; reason: string }) {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "status");
      await checkVersion(viewer, current, input.version);
      if (current.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      requireRight(acc, "close_without_completion");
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
      const scheme = await schemeFor(viewer, current);
      if (
        current.outcome !== null ||
        scheme.statuses.some((status) => status.id === current.status_id && status.category === "done")
      )
        throw new AppError(409, "conflict", "Reopen the ticket before closing it again");
      const target = cancelTarget(scheme);
      if (!target) throw new AppError(409, "conflict", "The scheme has no status for cancelling");
      await assertTicketRequirements(
        db,
        access,
        cancellationRequirements(target),
        { ...(await snapshot(current)), outcome: CANCELLED_OUTCOME },
        viewer,
      );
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
