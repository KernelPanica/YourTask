import type { Ticket, FieldValue } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { typeService } from "../ticket-types/types.js";
import { fieldService } from "../ticket-types/fields.js";
import { scaleService } from "../ticket-types/scales.js";
import { schemeService } from "../ticket-types/schemes.js";
import { dimensionService } from "../directory/dimensions.js";
import { groupService, FEATURE_TEAMS, GUILDS } from "../directory/groups.js";
import { activeSpaceSql } from "../spaces/lifecycle-state.js";
import type { TicketService } from "../tickets/service.js";

export function dashEditOptions(db: Database, tickets: TicketService) {
  const types = typeService(db);
  async function spaces(viewer: UserRow) {
    const ctx = await tickets.access.context(viewer);
    const visible = await tickets.access.visibleSpaceIds(viewer, ctx);
    const rows = (await db
      .prepare(`SELECT s.id,s.name FROM spaces s WHERE s.is_test=0 AND ${activeSpaceSql("s")} ORDER BY lower(s.name)`)
      .all()) as { id: string; name: string }[];
    const result = [];
    for (const row of rows)
      if (
        (visible === "all" || visible.has(row.id)) &&
        (await tickets.access.spaceRights(viewer, row.id, ctx)).has("create")
      )
        result.push(row);
    return result;
  }
  async function fields(viewer: UserRow, ticket: Ticket) {
    const { edit, assign, editTeam, firstTeam } = ticket.permissions;
    const canSetTeam = Boolean(editTeam || (!ticket.values.team && firstTeam));
    if (ticket.archived || !(edit || canSetTeam)) return [];
    const type = await types.get(viewer, ticket.typeId);
    const permitted = new Set(type.fieldIds.filter((id) => !type.documentFieldIds?.includes(id)));
    const masked = new Set(ticket.masked);
    const catalog = (await fieldService(db).list(viewer)).filter(
      (field) =>
        permitted.has(field.id) &&
        !masked.has(field.key) &&
        !masked.has("values") &&
        !masked.has("values." + field.key),
    );
    const result = [];
    for (const field of catalog) {
      // Do not load a list of people or options for a field the viewer cannot change.
      const editable = field.key === "team" ? canSetTeam : field.key === "coordinator" ? edit && assign : edit;
      if (!editable) continue;
      let options = field.options;
      let multiple = field.multiple;
      let kind: string = field.kind;
      if (field.kind === "estimate" && field.scaleId) {
        const scale = await scaleService(db).get(viewer, field.scaleId);
        kind = scale.kind === "numeric" ? "number" : "list";
        options = scale.values;
      } else if (field.kind === "dimension" && field.dimensionId) {
        const dimension = await dimensionService(db).get(viewer, field.dimensionId);
        multiple = dimension.multiple;
        options =
          dimension.kind === "list"
            ? dimension.options
            : (await groupService(db, dimension.source === "guilds" ? GUILDS : FEATURE_TEAMS).list(viewer)).map(
                ({ id, name }) => ({ id, label: name }),
              );
        kind = "list";
      } else if (field.kind === "person") {
        options = (await db
          .prepare(
            "SELECT id,name AS label FROM users WHERE is_test=0 AND deactivated_at IS NULL ORDER BY lower(name) LIMIT 1000",
          )
          .all()) as { id: string; label: string }[];
        kind = "list";
      }
      if (field.key === "team" && !editTeam) {
        if (firstTeam !== "all") options = options.filter(({ id }) => firstTeam?.includes(id));
        if (!options.length) continue;
      }
      result.push({
        key: field.key,
        ...(field.kind === "estimate" ? { estimate: true } : {}),
        name: field.name,
        kind,
        multiple,
        options,
        editable,
        value: ticket.values[field.key] ?? null,
      });
    }
    return result;
  }
  return {
    spaces,
    async detail(viewer: UserRow, ticket: Ticket) {
      if (ticket.archived) return;
      const editableFields = await fields(viewer, ticket);
      if (!ticket.permissions.status)
        return editableFields.length ? { fields: editableFields, statuses: [] } : undefined;
      const scheme = await schemeService(db).get(viewer, ticket.typeId, ticket.spaceId);
      const readiness = await tickets.transitionReadiness(viewer, ticket.id);
      if (readiness.version !== ticket.version) return;
      const statuses = scheme.statuses.flatMap(({ id, name }) => {
        const choices = readiness.choices.filter((choice) => choice.statusId === id);
        if (!choices.length) return [];
        return [
          {
            id,
            name,
            outcomes: choices.flatMap(({ outcome }) => (outcome ? [outcome] : [])),
            blocked: choices.every(({ blockers }) => blockers.length > 0),
          },
        ];
      });
      return {
        fields: editableFields,
        statuses,
        currentStatusName: scheme.statuses.find((status) => status.id === ticket.statusId)?.name,
      };
    },
    async setField(viewer: UserRow, key: string, version: number, fieldKey: string, value: FieldValue) {
      const ticket = await tickets.get(viewer, key);
      const field = (await fields(viewer, ticket)).find((candidate) => candidate.key === fieldKey);
      if (!field) throw new AppError(403, "forbidden", "This field is not available for roadmap editing");
      return tickets.update(viewer, key, { version, values: { [fieldKey]: value } });
    },
  };
}
