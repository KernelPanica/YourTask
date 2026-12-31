import { workflowTypeBindings, workflowFieldKey } from "./workflow-bindings.js";
import {
  readDescriptionSection,
  writeDescriptionSection,
  type ChecklistItem,
  type FieldValue,
  type Right,
  type TicketPatch,
} from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import { forbidden } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { requireVisiblePeople } from "../directory/common.js";
import { AppError } from "../errors.js";
import { notifier } from "../notifications/service.js";
import { canonicalTags } from "../tags/service.js";
import { json } from "../ticket-types/common.js";
import type { typeService } from "../ticket-types/types.js";
import {
  ABSENCE_REASON,
  validAbsenceCapacityValues,
  absenceAssignee,
  absenceManagers,
  absenceTitle,
  canManageAbsence,
  isAbsenceType,
  validateAbsencePeriod,
} from "./absence.js";
import { basicEdits, rejectFrozenRequirements } from "./basic-edits.js";
import { historyService } from "./history.js";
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
      if (Object.keys(patch.values ?? {}).some((key) => key !== ABSENCE_REASON)) requireRight(acc, "dates");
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
        !validAbsenceCapacityValues(db, patch.values, {
          startDate: start,
          endDate: end,
          previous: json<Record<string, unknown>>(current.field_values, {}),
        }) ||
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
    const sections = json<Record<string, string>>(current.description_sections, {});
    if (
      Object.keys(sections).length &&
      (patch.description !== undefined ||
        Object.keys(sections).some((key) => Object.prototype.hasOwnProperty.call(patch.values ?? {}, key)))
    ) {
      const masked = await access.maskedFields(acc.profiles);
      let description = patch.description ?? current.description;
      const values = { ...patch.values };
      for (const [key, heading] of Object.entries(sections)) {
        if (masked.has(key)) {
          description = writeDescriptionSection(
            description,
            heading,
            readDescriptionSection(current.description, heading) ?? "",
          );
          continue;
        }
        if (patch.values && Object.prototype.hasOwnProperty.call(patch.values, key))
          description = writeDescriptionSection(description, heading, String(patch.values[key] ?? ""));
        values[key] = readDescriptionSection(description, heading) || null;
      }
      patch = { ...patch, description, values };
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
    const startChanged = patch.startDate !== undefined && patch.startDate !== current.start_date;
    const endChanged = patch.endDate !== undefined && patch.endDate !== current.end_date;
    const nextStart = patch.startDate === undefined ? current.start_date : patch.startDate;
    const nextEnd = patch.endDate === undefined ? current.end_date : patch.endDate;
    if ((startChanged || endChanged) && nextStart && nextEnd && nextStart > nextEnd)
      throw new AppError(422, "validation_failed", "End date must not precede start date", [
        { field: endChanged ? "endDate" : "startDate", message: "End date must not precede start date" },
      ]);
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
      const config = (await workflowTypeBindings(db, current.type_id)).config;
      const decisionKey = await workflowFieldKey(db, current.type_id, config.decision?.fieldId);
      if (
        decisionKey &&
        patch.values[decisionKey] !== undefined &&
        patch.values[decisionKey] !== before.values[decisionKey] &&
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
      const previous = json<Record<string, FieldValue>>(current.field_values, {});
      const checked = await types.checkValues(viewer, current.type_id, provided, previous);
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
    const previousCustomers = before.people.customers ?? (before.people.customer ? [before.people.customer] : []);
    const previousReviewers = before.people.reviewers ?? (before.people.tester ? [before.people.tester] : []);
    // Legacy scalar writes may replace the first person while retaining all additional assignments.
    const incoming = (many: string[] | undefined, one: string | null | undefined, retained: { id: string }[]) =>
      many ??
      (one === undefined
        ? undefined
        : one === null
          ? []
          : [...new Set([one, ...retained.slice(1).map((person) => person.id)])]);
    const customerIds = incoming(peoplePatch?.customerIds, peoplePatch?.customerId, previousCustomers);
    const reviewerIds = incoming(peoplePatch?.reviewerIds, peoplePatch?.testerId, previousReviewers);
    if (customerIds)
      want(
        "edit",
        !sameSet(
          customerIds,
          previousCustomers.map((person) => person.id),
        ),
      );
    if (reviewerIds)
      want(
        "edit",
        !sameSet(
          reviewerIds,
          previousReviewers.map((person) => person.id),
        ),
      );
    if (patch.reviewPolicy !== undefined) {
      want("edit", patch.reviewPolicy !== (current.review_policy ?? "any"));
      sets.push(["review_policy", patch.reviewPolicy]);
    }
    for (const right of need) requireRight(acc, right);
    const assignees = peoplePatch?.assigneeIds
      ? await requirePeople(viewer, peoplePatch.assigneeIds, "people.assigneeIds", ids("assignees"))
      : undefined;
    const watchers = peoplePatch?.watcherIds
      ? await requirePeople(viewer, peoplePatch.watcherIds, "people.watcherIds", ids("watchers"))
      : undefined;
    const customer = customerIds
      ? await requirePeople(
          viewer,
          customerIds,
          "people.customerIds",
          previousCustomers.map((person) => person.id),
        )
      : undefined;
    const tester = reviewerIds
      ? await requirePeople(
          viewer,
          reviewerIds,
          "people.reviewerIds",
          previousReviewers.map((person) => person.id),
        )
      : undefined;
    let ownerBefore: string | null = null;
    if (peoplePatch?.ownerId !== undefined) {
      requireRight(acc, "edit");
      const feature = await get(viewer, current.id);
      if (feature.people.owners !== undefined)
        throw new AppError(422, "validation_failed", "The active assignees own this feature", [
          { field: "people.assigneeIds", message: "Change the active assignees instead" },
        ]);
      if (feature.people.owner === undefined)
        throw new AppError(422, "validation_failed", "Only stories have a feature owner");
      const selected = assignees ?? ids("assignees");
      if (
        selected.length === 1 &&
        selected[0] !== peoplePatch.ownerId &&
        !before.people.assignees.some((person) => person.id === selected[0] && person.deactivated)
      )
        throw new AppError(422, "validation_failed", "The sole active assignee is the feature owner");
      if (!feature.permissions.edit || feature.archived)
        throw new AppError(403, "forbidden", "Editing this feature is required to change its owner");
      if (peoplePatch.ownerId) {
        await requireVisiblePeople(db, viewer, [peoplePatch.ownerId], "people.ownerId");
        if (!(await db.prepare("SELECT 1 FROM users WHERE id=? AND deactivated_at IS NULL").get(peoplePatch.ownerId)))
          throw new AppError(422, "validation_failed", "Choose an active feature owner");
      }
      ownerBefore = feature.people.owner?.id ?? null;
    }
    const assignedBefore = new Set(ids("assignees"));
    await bump(current, viewer, sets, before, patch.wipOverride?.reason, async () => {
      if (assignees) await writePeople(current.id, "assignee", assignees);
      if (watchers) await writePeople(current.id, "watcher", watchers);
      if (customer) await writePeople(current.id, "customer", customer);
      if (tester) await writePeople(current.id, "tester", tester);
      if (peoplePatch?.ownerId !== undefined) {
        await db
          .prepare(
            "INSERT INTO ticket_rework(ticket_id,owner_id) VALUES (?,?) ON CONFLICT(ticket_id) DO UPDATE SET owner_id=excluded.owner_id",
          )
          .run(current.id, peoplePatch.ownerId);
        const historyValue = async (id: string | null) => {
          if (!id) return null;
          const person = (await db.prepare("SELECT name FROM users WHERE id=?").get(id)) as
            | { name: string }
            | undefined;
          return { raw: id, text: person?.name ?? id };
        };
        await historyService(db).record(current.id, mutation.actorOf(viewer), [
          {
            field: "owner",
            from: await historyValue(ownerBefore),
            to: await historyValue(peoplePatch.ownerId),
          },
        ]);
      }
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
