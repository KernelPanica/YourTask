import { type ChecklistItem, type FieldValue, type Right, type TicketPatch } from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import { forbidden } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { notifier } from "../notifications/service.js";
import { canonicalTags } from "../tags/service.js";
import { json } from "../ticket-types/common.js";
import type { typeService } from "../ticket-types/types.js";
import {
  ABSENCE_REASON,
  absenceAssignee,
  absenceManagers,
  absenceTitle,
  canManageAbsence,
  isAbsenceType,
  validateAbsencePeriod,
} from "./absence.js";
import { basicEdits, rejectFrozenRequirements } from "./basic-edits.js";
import { sharedTeams } from "./shared-meta.js";

import type { TicketMutation } from "./ticket-mutation.js";

type PeopleRole = "assignee" | "customer" | "tester" | "watcher";
interface EditPeople {
  requirePeople(
    viewer: UserRow,
    ids: readonly string[],
    field: string,
    retained?: readonly string[],
  ): Promise<string[]>;
  writePeople(ticketId: string, role: PeopleRole, ids: readonly string[]): Promise<void>;
  cleanChecklist(ticketId: string, items: readonly ChecklistItem[]): Promise<ChecklistItem[]>;
}

/** Editable fields, field masks and people form one versioned update use case. */
export function ticketEditing(
  db: Database,
  access: ReturnType<typeof accessService>,
  types: ReturnType<typeof typeService>,
  mutation: TicketMutation,
  people: EditPeople,
) {
  const { load, checkVersion, requireRight, snapshot, schemeFor, bump, get } = mutation;
  const { requirePeople, writePeople, cleanChecklist } = people;
  return async function update(viewer: UserRow, keyOrId: string, patch: TicketPatch) {
    const ctx = await access.context(viewer);
    const { row: current, acc } = await load(viewer, keyOrId, ctx);
    await checkVersion(viewer, current, patch.version);
    if (isAbsenceType(current.type_id)) {
      const previousPerson = await absenceAssignee(db, current.id);
      if (!previousPerson || !(await canManageAbsence(db, viewer, previousPerson))) throw forbidden("edit");
      if (
        patch.people?.assigneeIds &&
        (patch.people.assigneeIds.length !== 1 || patch.people.assigneeIds[0] !== previousPerson)
      ) {
        throw new AppError(422, "validation_failed", "The person on an absence record cannot be changed");
      }
      const start = patch.startDate === undefined ? current.start_date : patch.startDate;
      const end = patch.endDate === undefined ? current.end_date : patch.endDate;
      validateAbsencePeriod(start, end);
      if (
        (patch.description !== undefined && patch.description !== "") ||
        patch.checklist?.length ||
        (patch.values && Object.keys(patch.values).some((key) => key !== ABSENCE_REASON)) ||
        patch.blocked ||
        patch.blockedReason ||
        patch.people?.customerId ||
        patch.people?.testerId
      ) {
        throw new AppError(400, "validation_failed", "Use the protected absence reason field");
      }
      patch = {
        ...patch,
        title: await absenceTitle(db, previousPerson, start!, end!),
        description: "",
        people: {
          ...patch.people,
          watcherIds: [
            ...new Set([
              ...(patch.people?.watcherIds ?? (await snapshot(current)).people.watchers.map((person) => person.id)),
              ...(await absenceManagers(db, previousPerson)),
            ]),
          ],
        },
      };
    }
    const sets: [string, unknown][] = [];
    const need = new Set<Right>();
    const before = await snapshot(current);
    const frozen = (await schemeFor(viewer, current)).statuses.find(
      (status) => status.id === current.status_id,
    )?.freezeRequirements;
    // Право нужно только на то, что действительно меняется: клиент может прислать всю форму целиком.
    const differs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
    const sameSet = (a: readonly string[], b: readonly string[]) => !differs([...a].sort(), [...b].sort());
    const want = (right: Right, changed: boolean) => {
      if (changed) need.add(right);
    };
    const basic = basicEdits(current, patch, frozen);
    want("edit", basic.diff.length > 0);
    sets.push(...basic.sets);
    if (patch.checklist !== undefined) {
      const cleaned = await cleanChecklist(current.id, patch.checklist);
      const criteria = (items: ChecklistItem[]) => items.map(({ done: _done, ...item }) => item);
      if (frozen && differs(criteria(cleaned), criteria(before.checklist))) rejectFrozenRequirements();
      want("edit", differs(cleaned, before.checklist));
      sets.push(["checklist", JSON.stringify(cleaned)]);
    }
    if (patch.tags !== undefined) {
      const cleaned = await canonicalTags(db, patch.tags, viewer);
      want("edit", differs(cleaned, before.tags));
      sets.push(["tags", JSON.stringify(cleaned)]);
    }
    if (patch.startDate !== undefined) {
      want("dates", patch.startDate !== current.start_date);
      sets.push(["start_date", patch.startDate]);
    }
    if (patch.endDate !== undefined) {
      want("dates", patch.endDate !== current.end_date);
      sets.push(["end_date", patch.endDate]);
    }
    if (patch.blocked !== undefined) {
      const reason = patch.blockedReason?.trim() || null;
      if (patch.blocked && !reason) {
        throw new AppError(400, "validation_failed", "Say why the ticket is blocked", [
          { field: "blockedReason", message: "a reason is required" },
        ]);
      }
      want("edit", patch.blocked !== before.blocked || (patch.blocked && reason !== current.blocked_reason));
      sets.push(["blocked", Number(patch.blocked)], ["blocked_reason", patch.blocked ? reason : null]);
    }
    if (patch.values !== undefined) {
      if (
        patch.values.bug_decision !== undefined &&
        patch.values.bug_decision !== before.values.bug_decision &&
        (await db.prepare("SELECT 1 FROM ticket_rework WHERE ticket_id = ? AND feature_id IS NOT NULL").get(current.id))
      ) {
        throw new AppError(403, "forbidden", "Use the feature owner's bug decision action");
      }
      const masked = await access.maskedFields(acc.profiles);
      // Поле под маской клиент не знает: пустое значение для него — «не трогать», значение — отказ.
      const hidden = Object.entries(patch.values).filter(
        ([key, value]) => masked.has(key) && value !== null && value !== "",
      );
      if (hidden.length) {
        throw new AppError(403, "forbidden", "Some fields are hidden from your role", [
          ...hidden.map(([key]) => ({ field: `values.${key}`, message: "hidden by the field mask" })),
        ]);
      }
      const incoming = Object.fromEntries(Object.entries(patch.values).filter(([key]) => !masked.has(key)));
      if (incoming.involvedTeams !== undefined && !before.values.team) {
        const projected = (await sharedTeams(db, viewer, current.id)).map(({ id }) => id).sort();
        const received = Array.isArray(incoming.involvedTeams) ? [...incoming.involvedTeams].sort() : [];
        if (!differs(projected, received)) delete incoming.involvedTeams;
      }
      if (incoming.coordinator !== undefined && differs(incoming.coordinator, before.values.coordinator)) {
        requireRight(acc, "assign");
        const candidate = incoming.coordinator;
        if (candidate && typeof candidate === "string") await requirePeople(viewer, [candidate], "coordinator");
      }
      // Проверяем только присланные значения: скрытые значения полей, убранных из типа, не трогаем (R-2.7).
      const provided = Object.fromEntries(
        Object.entries(incoming).filter(([, value]) => value !== null && value !== ""),
      );
      const checked = await types.checkValues(viewer, current.type_id, provided);
      const previous = json<Record<string, FieldValue>>(current.field_values, {});
      const next = { ...previous, ...checked };
      for (const [key, value] of Object.entries(incoming)) if (value === null || value === "") delete next[key];
      if (differs(next.team, previous.team) && !acc.editTeam) {
        if (
          previous.team ||
          typeof next.team !== "string" ||
          !(acc.firstTeam === "all" || acc.firstTeam?.includes(next.team))
        )
          throw forbidden("assign");
      }
      want(
        "edit",
        Object.keys(incoming).some((key) => key !== "team" && differs(next[key], previous[key])),
      );
      sets.push(["field_values", JSON.stringify(next)]);
    }
    const peoplePatch = patch.people;
    const ids = (role: "assignees" | "watchers") => before.people[role].map((person) => person.id);
    if (peoplePatch?.assigneeIds) want("assign", !sameSet(peoplePatch.assigneeIds, ids("assignees")));
    if (peoplePatch?.watcherIds) want("edit", !sameSet(peoplePatch.watcherIds, ids("watchers")));
    if (peoplePatch?.customerId !== undefined)
      want("edit", (peoplePatch.customerId ?? null) !== (before.people.customer?.id ?? null));
    if (peoplePatch?.testerId !== undefined)
      want("edit", (peoplePatch.testerId ?? null) !== (before.people.tester?.id ?? null));
    for (const right of need) requireRight(acc, right);
    // Existing links may reference historical people absent from the active directory.
    // Only retain them in their current role; additions still require directory access.
    const assignees = peoplePatch?.assigneeIds
      ? await requirePeople(viewer, peoplePatch.assigneeIds, "people.assigneeIds", ids("assignees"))
      : undefined;
    const watchers = peoplePatch?.watcherIds
      ? await requirePeople(viewer, peoplePatch.watcherIds, "people.watcherIds", ids("watchers"))
      : undefined;
    const customer =
      peoplePatch?.customerId === undefined
        ? undefined
        : await requirePeople(
            viewer,
            peoplePatch.customerId ? [peoplePatch.customerId] : [],
            "people.customerId",
            before.people.customer ? [before.people.customer.id] : [],
          );
    const tester =
      peoplePatch?.testerId === undefined
        ? undefined
        : await requirePeople(
            viewer,
            peoplePatch.testerId ? [peoplePatch.testerId] : [],
            "people.testerId",
            before.people.tester ? [before.people.tester.id] : [],
          );
    const assignedBefore = new Set(ids("assignees"));
    await bump(current, viewer, sets, before, patch.wipOverride?.reason, async () => {
      if (assignees) await writePeople(current.id, "assignee", assignees);
      if (watchers) await writePeople(current.id, "watcher", watchers);
      if (customer) await writePeople(current.id, "customer", customer);
      if (tester) await writePeople(current.id, "tester", tester);
    });
    // Назначение (R-2.27): только тем, кого добавили.
    const added = (assignees ?? []).filter((id) => !assignedBefore.has(id));
    if (added.length) {
      await notifier(db).publish({
        kind: "assigned",
        actorId: viewer.id,
        recipients: added,
        entries: [{ ticketId: current.id }],
      });
    }
    return await get(viewer, current.id);
  };
}
