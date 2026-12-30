import { assertTypeCreationEnabled } from "./type-retirement.js";
import { activateConditionalRules } from "./workflow-conditions.js";
import { renderTemplateDescription, type Ticket, type TicketCreateInput } from "@yourtask/contracts";
import { randomUUID } from "node:crypto";
import { forbidden } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { createdAsTest } from "../directory/common.js";
import { AppError } from "../errors.js";
import { schemeService } from "../ticket-types/schemes.js";
import { typeService } from "../ticket-types/types.js";
import {
  validAbsenceCapacityValues,
  absenceManagers,
  absenceTitle,
  canManageAbsence,
  isAbsenceType,
  validateAbsencePeriod,
} from "./absence.js";
import { historyService, type Change, type HistoryActor } from "./history.js";
import { numberingService } from "./numbering.js";
import type { TicketMutation } from "./ticket-mutation.js";
import { type TicketRow } from "./ticket-row.js";

/** Only a resolved server-side original may supply frozen field bindings. */
export type CreationOrigin = string | { clonedFrom: Pick<Ticket, "key" | "descriptionSections"> };
import { treeStore } from "./tree.js";

interface InsertionContext {
  snapshot: TicketMutation["snapshot"];
  actorOf(viewer: UserRow, detail?: string | null): HistoryActor;
  requirePeople(viewer: UserRow, ids: readonly string[], field: string): Promise<string[]>;
  writePeople(ticketId: string, role: "assignee" | "watcher", ids: readonly string[]): Promise<void>;
}

/** Initial ticket state, template defaults and creation journal. Caller owns the transaction. */
export function ticketInsertion(db: Database, keyPrefix: string, context: InsertionContext) {
  const { snapshot, actorOf, requirePeople, writePeople } = context;
  const types = typeService(db);
  const schemes = schemeService(db);
  const history = historyService(db);
  const tree = treeStore(db);
  const numbering = numberingService(db, tree, history);
  async function nextNumber() {
    const row = (await db
      .prepare("UPDATE ticket_counter SET last_number = last_number + 1 WHERE id = 1 RETURNING last_number AS value")
      .get()) as { value: number };
    return row.value;
  }

  async function insertTicket(
    viewer: UserRow,
    input: TicketCreateInput,
    spaceId: string,
    managedTeams: string[] | null,
    origin?: CreationOrigin,
    initialTeamId?: string,
  ) {
    const original = typeof origin === "object" ? origin.clonedFrom : undefined;
    const detail = typeof origin === "string" ? origin : original ? `Cloned from ${original.key}` : undefined;
    const type = await types.visibleType(viewer, input.typeId);
    await assertTypeCreationEnabled(db, type.id);
    const absence = isAbsenceType(type.id);
    const absencePerson = input.people?.assigneeIds ?? [viewer.id];
    if (absence) {
      if (absencePerson.length !== 1) throw new AppError(400, "validation_failed", "Choose exactly one absent person");
      await requirePeople(viewer, absencePerson, "people.assigneeIds");
      if (!(await canManageAbsence(db, viewer, absencePerson[0]!))) throw forbidden("create");
      validateAbsencePeriod(input.startDate, input.endDate);
      if (input.parentKey || input.childKey)
        throw new AppError(400, "validation_failed", "Absences are standalone tickets");
      if (!validAbsenceCapacityValues(db, input.values, { startDate: input.startDate, endDate: input.endDate }))
        throw new AppError(400, "validation_failed", "Use the absence reason field");
    } else if (input.startDate !== undefined || input.endDate !== undefined || input.people || input.values) {
      throw new AppError(400, "validation_failed", "Creation fields are only supported for an absence");
    }
    const defaultTemplate =
      (type.key === "build" || absence) && !input.templateId
        ? (
            (await db
              .prepare("SELECT id FROM ticket_templates WHERE type_id = ? ORDER BY position LIMIT 1")
              .get(type.id)) as { id: string } | undefined
          )?.id
        : undefined;
    const templateId = input.templateId ?? defaultTemplate;
    const resolved = templateId ? await types.resolveTemplate(viewer, templateId) : null;
    const template = resolved?.template;
    if (template && template.typeId !== type.id) {
      throw new AppError(400, "validation_failed", "The template belongs to another type", [
        { field: "templateId", message: "choose a template of this type" },
      ]);
    }
    if (managedTeams !== null) {
      const requested = initialTeamId ?? template?.values.team;
      if (absence || !managedTeams.length || (requested && !managedTeams.includes(String(requested))))
        throw forbidden("create");
      if (!requested && managedTeams.length !== 1)
        throw new AppError(422, "validation_failed", "Choose one of the teams you manage", [
          { field: "teamId", message: "choose a managed team" },
        ]);
      initialTeamId = requested ? String(requested) : managedTeams[0];
    }
    const first = (await schemes.forType(type, spaceId)).statuses[0];
    if (!first) throw new AppError(409, "conflict", "The type has no statuses");
    if (absence && first.category !== "queue")
      throw new AppError(422, "validation_failed", "Absences must start as planned");
    // Preserve an explicit description, including an intentionally empty string.
    const { description, sectionValues, descriptionSections } = renderTemplateDescription(
      absence ? "" : (input.description ?? template?.description ?? ""),
      resolved?.forCreation ?? {},
      !absence && input.description === undefined ? (resolved?.sectionFields ?? []) : [],
    );
    if (description.length > 100_000 || Object.values(sectionValues).some((value) => String(value).length > 5000))
      throw new AppError(400, "validation_failed", "Template description exceeds the ticket field limit", [
        { field: "description", message: "use up to 100000 characters with at most 5000 per linked field" },
      ]);
    const id = randomUUID();
    const now = Date.now();
    const number = await nextNumber();
    const row = (await db
      .prepare(
        `INSERT INTO tickets (id, number, key, space_id, type_id, status_id, title, description, checklist, field_values,
         is_test, created_by, updated_by, created_at, updated_at, status_changed_at, root_position, start_date, end_date, description_sections, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        id,
        number,
        `${keyPrefix}-${number}`,
        spaceId,
        type.id,
        first.id,
        absence ? await absenceTitle(db, absencePerson[0]!, input.startDate!, input.endDate!) : input.title.trim(),
        description,
        JSON.stringify(
          absence ? [] : (template?.checklist ?? []).map((text) => ({ id: randomUUID(), text, done: false })),
        ),
        JSON.stringify(
          absence
            ? await types.checkValues(viewer, type.id, input.values ?? {})
            : {
                ...(resolved?.forCreation ?? {}),
                ...sectionValues,
                ...(template?.creatorAsCoordinator ? { coordinator: viewer.id } : {}),
                ...(initialTeamId ? await types.checkValues(viewer, type.id, { team: initialTeamId }) : {}),
              },
        ),
        createdAsTest(viewer),
        viewer.id,
        viewer.id,
        now,
        now,
        now,
        await numbering.rootPosition(spaceId),
        absence ? input.startDate : null,
        absence ? input.endDate : null,
        JSON.stringify(original ? (original.descriptionSections ?? {}) : descriptionSections),
        JSON.stringify(template?.tags ?? []),
      )) as TicketRow;
    await tree.addNode(id);
    if (absence) {
      await writePeople(id, "assignee", absencePerson);
      await writePeople(id, "watcher", await absenceManagers(db, absencePerson[0]!));
    }
    const ticket = await snapshot(row, viewer);
    await activateConditionalRules(db, ticket);
    const changes: Change[] = await history.diff(null, ticket);
    if (template)
      changes.splice(1, 0, { field: "template", from: null, to: { raw: template.id, text: template.name } });
    await history.record(id, actorOf(viewer, detail), changes, now);
    return { row, ticket };
  }

  return insertTicket;
}
