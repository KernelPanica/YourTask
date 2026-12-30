import { canonicalTags } from "../tags/service.js";
import { workCategories, type WorkCategory } from "@yourworkspace/client/activity";
import { forEachSeries } from "../db/series.js";
import { requireAdministrator } from "../access/administrator.js";
import { canEditTicketTypes } from "../access/type-editor.js";
import { jsonExtract, rowIdentity } from "../db/product-sql.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import {
  CANCELLED_OUTCOME,
  COLOR_PATTERN,
  DEFAULT_OUTCOMES,
  type Outcome,
  DEFAULT_ROLLUPS,
  eligibleDescriptionFields,
  PROGRESS_SOURCES,
  TYPE_ICONS,
  type FieldValue,
  type RollupSettings,
  type TicketField,
  type TicketTemplate,
  type TicketTemplateInput,
  type TicketType,
  type TicketTypeInput,
  type TypeIcon,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import {
  createdAsTest,
  idListSchema,
  idParams,
  isUniqueViolation,
  nameSchema,
  visibleSql,
} from "../directory/common.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { historyService } from "../tickets/history.js";
import { rollupService } from "../tickets/rollups.js";
import { treeStore } from "../tickets/tree.js";
import { fieldValueSchema, json, placeholders, systemKey } from "./common.js";
import { fieldService } from "./fields.js";
import { scaleService } from "./scales.js";

/**
 * Типы тикетов и шаблоны (R-2.5, R-2.7, R-2.12, docs/adr/0010).
 * Тип: имя, цвет, иконка, поля, шаблоны, настройки свёрток (только хранение — считает YT-10)
 * и ограничитель подчинения (какие типы могут быть родителем), который действует только
 * в пространствах, где включён. Шаблон подставляет структуру описания, чеклист и значения полей.
 */
interface TypeRow {
  activity_category: WorkCategory | null;
  id: string;
  key: string;
  name: string;
  color: string;
  icon: TypeIcon;
  icon_color: string | null;
  rollups: string;
  outcomes: string;
  is_system: number;
}

interface TemplateRow {
  creator_as_coordinator: number;
  description_field_ids: string | null;
  tags: string;
  id: string;
  type_id: string;
  name: string;
  description: string;
  checklist: string;
  field_values: string;
  is_system: number;
}

const rollupsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "boolean", description: "First child in progress moves the parent; all closed raises a flag" },
    progress: { type: "string", enum: PROGRESS_SOURCES },
    progressByEstimate: { type: "boolean", description: "Weight children by estimate instead of equally" },
    dates: { type: "boolean" },
    estimates: { type: "boolean" },
  },
} as const;

const outcomeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key", "label"],
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_]{1,39}$" },
    label: { type: "string", minLength: 1, maxLength: 60, pattern: "\\S" },
  },
} as const;

const activitySchema = { type: "string", enum: workCategories } as const;

const typeSchema = {
  type: "object",
  required: [
    "id",
    "key",
    "name",
    "color",
    "icon",
    "iconColor",
    "fieldIds",
    "rollups",
    "outcomes",
    "allowedParentTypeIds",
    "templates",
    "system",
  ],
  properties: {
    id: { type: "string" },
    creationEnabled: { type: "boolean" },
    key: { type: "string" },
    name: { type: "string" },
    color: { type: "string" },
    activityCategory: activitySchema,
    icon: { type: "string", enum: TYPE_ICONS },
    iconColor: { anyOf: [{ type: "null" }, { type: "string", pattern: COLOR_PATTERN }] },
    fieldIds: { type: "array", items: { type: "string" }, description: "Fields in card order" },
    reviewFieldId: { type: "string" },
    documentFieldIds: { type: "array", items: { type: "string" } },
    rollups: { ...rollupsSchema, required: ["status", "progress", "progressByEstimate", "dates", "estimates"] },
    allowedParentTypeIds: {
      type: "array",
      items: { type: "string" },
      description: "Subordination rule: allowed parent types; empty means any. Applies only where a space enables it.",
    },
    templates: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "name"],
        properties: { id: { type: "string" }, name: { type: "string" } },
      },
    },
    outcomes: { type: "array", items: outcomeSchema },
    system: { type: "boolean" },
  },
} as const;

const templateSchema = {
  type: "object",
  required: ["id", "typeId", "name", "description", "checklist", "values", "system"],
  properties: {
    descriptionFieldIds: idListSchema,
    creatorAsCoordinator: { type: "boolean" },
    id: { type: "string" },
    typeId: { type: "string" },
    name: { type: "string" },
    description: { type: "string", description: "Description structure, Markdown" },
    checklist: { type: "array", items: { type: "string" } },
    tags: { type: "array", items: { type: "string" } },
    values: { type: "object", additionalProperties: fieldValueSchema, description: "Field values by system name" },
    system: { type: "boolean" },
  },
} as const;

const typeInputProperties = {
  activityCategory: activitySchema,
  name: nameSchema,
  color: { type: "string", pattern: COLOR_PATTERN },
  icon: { type: "string", enum: TYPE_ICONS },
  iconColor: { anyOf: [{ type: "null" }, { type: "string", pattern: COLOR_PATTERN }] },
  fieldIds: idListSchema,
  documentFieldIds: idListSchema,
  rollups: rollupsSchema,
  allowedParentTypeIds: idListSchema,
  outcomes: { type: "array", minItems: 1, maxItems: 20, items: outcomeSchema },
} as const;

const templateInputProperties = {
  creatorAsCoordinator: { type: "boolean" },
  descriptionFieldIds: { ...idListSchema, uniqueItems: true, maxItems: 100 },
  tags: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 60 } },
  name: nameSchema,
  description: { type: "string", maxLength: 20_000 },
  checklist: { type: "array", maxItems: 100, items: { type: "string", minLength: 1, maxLength: 300, pattern: "\\S" } },
  values: { type: "object", maxProperties: 100, additionalProperties: fieldValueSchema },
} as const;

const invalid = (field: string, message: string): never => {
  throw new AppError(400, "validation_failed", "Invalid value", [{ field, message }]);
};

/** Исходы типа: уникальные ключи, «отменено» обязательно (отмена доступна из любого статуса). */
function checkOutcomes(outcomes: readonly Outcome[]) {
  const keys = new Set<string>();
  for (const outcome of outcomes) {
    if (keys.has(outcome.key)) invalid("outcomes", `duplicate outcome "${outcome.key}"`);
    keys.add(outcome.key);
  }
  if (!keys.has(CANCELLED_OUTCOME)) invalid("outcomes", 'the outcome "cancelled" is required');
  return outcomes.map((outcome) => ({ key: outcome.key, label: outcome.label.trim() }));
}

/** Исходы, на которые ссылаются статусы схем типа. */
async function outcomesInUse(db: Database, typeId: string) {
  const rows = (await db
    .prepare("SELECT s.outcomes FROM scheme_statuses s JOIN status_schemes c ON c.id = s.scheme_id WHERE c.type_id = ?")
    .all(typeId)) as { outcomes: string }[];
  return [...new Set(rows.flatMap((row) => json<string[]>(row.outcomes, [])))];
}

/** Новому типу — простая схема по умолчанию: Backlog → In Progress → Done. */
async function createDefaultScheme(db: Database, typeId: string, now: number, outcomes: readonly string[]) {
  const schemeId = randomUUID();
  await db
    .prepare(
      "INSERT INTO status_schemes (id, type_id, space_id, strict_order, created_at, updated_at) VALUES (?, ?, NULL, 0, ?, ?)",
    )
    .run(schemeId, typeId, now, now);
  const insert = db.prepare(
    "INSERT INTO scheme_statuses (id, scheme_id, name, category, outcomes, position) VALUES (?, ?, ?, ?, ?, ?)",
  );
  await insert.run(randomUUID(), schemeId, "Backlog", "queue", "[]", 0);
  await insert.run(randomUUID(), schemeId, "In Progress", "in_progress", "[]", 1);
  await insert.run(randomUUID(), schemeId, "Done", "done", JSON.stringify(outcomes), 2);
}

/** Может ли тип быть родителем в пространстве: ограничитель действует, только если пространство его включило. */
export function canBeParent(enforced: boolean, childAllowedParents: readonly string[], parentTypeId: string) {
  return !enforced || childAllowedParents.length === 0 || childAllowedParents.includes(parentTypeId);
}

export function typeService(db: Database) {
  const fields = fieldService(db);
  const scales = scaleService(db);

  async function hydrate(viewer: UserRow, rows: TypeRow[]): Promise<TicketType[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const marks = placeholders(ids);
    const typeFields = (await db
      .prepare(
        `SELECT tf.type_id AS "typeId", tf.field_id AS "fieldId", tf.document_purpose AS purpose,
           CASE WHEN tf.field_id=${jsonExtract(db)}(${jsonExtract(db)}(w.config_json,'$.review'),'$.fieldId') AND f.kind='list' THEN 1 ELSE 0 END AS review
         FROM ticket_type_fields tf JOIN ticket_fields f ON f.id = tf.field_id
         LEFT JOIN workflow_type_bindings w ON w.type_id=tf.type_id
         WHERE tf.type_id IN (${marks}) AND ${visibleSql(viewer, "f.is_test")} ORDER BY tf.position`,
      )
      .all(...ids)) as { typeId: string; fieldId: string; purpose: number; review: number }[];
    const reviewFields = new Map(typeFields.filter((f) => f.review).map((f) => [f.typeId, f.fieldId]));
    const parents = (await db
      .prepare(
        `SELECT p.type_id AS "typeId", p.parent_type_id AS "parentId" FROM ticket_type_parents p JOIN ticket_types t ON t.id = p.parent_type_id
         WHERE p.type_id IN (${marks}) AND ${visibleSql(viewer, "t.is_test")} ORDER BY lower(t.name)`,
      )
      .all(...ids)) as { typeId: string; parentId: string }[];
    const templates = (await db
      .prepare(
        `SELECT id, type_id AS "typeId", name FROM ticket_templates WHERE type_id IN (${marks}) AND ${visibleSql(viewer)}
         ORDER BY position, lower(name)`,
      )
      .all(...ids)) as { id: string; typeId: string; name: string }[];
    const retired = (await db
      .prepare(`SELECT type_id FROM ticket_type_retirements WHERE creation_disabled=1 AND type_id IN (${marks})`)
      .all(...ids)) as { type_id: string }[];
    const disabled = new Set(retired.map((item) => item.type_id));
    return rows.map((row) => ({
      id: row.id,
      creationEnabled: !disabled.has(row.id),
      key: row.key,
      name: row.name,
      color: row.color,
      icon: row.icon,
      iconColor: row.icon_color,
      ...(row.is_system ? {} : { activityCategory: row.activity_category ?? "task" }),
      documentFieldIds: typeFields.filter((item) => item.typeId === row.id && item.purpose).map((item) => item.fieldId),
      fieldIds: typeFields.filter((item) => item.typeId === row.id).map((item) => item.fieldId),
      ...(reviewFields.has(row.id) ? { reviewFieldId: reviewFields.get(row.id)! } : {}),
      rollups: { ...DEFAULT_ROLLUPS, ...json<Partial<RollupSettings>>(row.rollups, {}) },
      outcomes: json<Outcome[]>(row.outcomes, DEFAULT_OUTCOMES),
      allowedParentTypeIds: parents.filter((item) => item.typeId === row.id).map((item) => item.parentId),
      templates: templates.filter((item) => item.typeId === row.id).map(({ id, name }) => ({ id, name })),
      system: row.is_system === 1,
    }));
  }

  const select =
    "SELECT id, key, name, color, icon, icon_color, activity_category, rollups, outcomes, is_system FROM ticket_types";

  async function requireIds(viewer: UserRow, table: string, ids: readonly string[], field: string) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return unique;
    const found = (await db
      .prepare(`SELECT id FROM ${table} WHERE id IN (${placeholders(unique)}) AND ${visibleSql(viewer)}`)
      .all(...unique)) as { id: string }[];
    if (found.length !== unique.length) invalid(field, "contains an unknown id");
    return unique;
  }

  async function writeLinks(viewer: UserRow, typeId: string, input: Partial<TicketTypeInput>) {
    if (input.fieldIds || input.documentFieldIds) {
      const previous = (await db
        .prepare("SELECT field_id, document_purpose FROM ticket_type_fields WHERE type_id = ? ORDER BY position")
        .all(typeId)) as { field_id: string; document_purpose: number }[];
      const ids = input.fieldIds
        ? await requireIds(viewer, "ticket_fields", input.fieldIds, "fieldIds")
        : previous.map((f) => f.field_id);
      const purposes = new Set(
        input.documentFieldIds ??
          previous.filter((f) => f.document_purpose && ids.includes(f.field_id)).map((f) => f.field_id),
      );
      for (const id of purposes) {
        const field = (await db.prepare("SELECT kind, is_system FROM ticket_fields WHERE id=?").get(id)) as
          | { kind: string; is_system: number }
          | undefined;
        if (!ids.includes(id) || field?.kind !== "text" || field.is_system)
          invalid("documentFieldIds", "Choose a non-system text field on this ticket type");
      }
      await db.prepare("DELETE FROM ticket_type_fields WHERE type_id = ?").run(typeId);
      const insert = db.prepare(
        "INSERT INTO ticket_type_fields (type_id, field_id, position, document_purpose) VALUES (?, ?, ?, ?)",
      );
      await forEachSeries(
        ids,
        async (fieldId, position) => await insert.run(typeId, fieldId, position, purposes.has(fieldId) ? 1 : 0),
      );
    }
    if (input.allowedParentTypeIds) {
      const ids = await requireIds(viewer, "ticket_types", input.allowedParentTypeIds, "allowedParentTypeIds");
      await db.prepare("DELETE FROM ticket_type_parents WHERE type_id = ?").run(typeId);
      const insert = db.prepare("INSERT INTO ticket_type_parents (type_id, parent_type_id) VALUES (?, ?)");
      for (const parentId of ids) await insert.run(typeId, parentId);
    }
  }

  // ---- проверка значений полей в шаблоне ----

  async function checkValue(viewer: UserRow, field: TicketField, value: FieldValue, path: string): Promise<FieldValue> {
    if (value === null || value === "") return null;
    const ids = (raw: FieldValue, multiple: boolean) => {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((item) => typeof item === "string")) invalid(path, "expected ids");
      if (!multiple && list.length > 1) invalid(path, "only one value is allowed");
      return list as string[];
    };
    switch (field.kind) {
      case "text":
        return typeof value === "string" ? value : invalid(path, "expected text");
      case "number":
        return typeof value === "number" && Number.isFinite(value) ? value : invalid(path, "expected a number");
      case "date":
        return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
          ? value
          : invalid(path, "expected a date YYYY-MM-DD");
      case "list": {
        const chosen = ids(value, field.multiple);
        if (!chosen.every((id) => field.options.some((option) => option.id === id)))
          invalid(path, "unknown list value");
        return field.multiple ? chosen : (chosen[0] ?? null);
      }
      case "person": {
        const chosen = ids(value, field.multiple);
        const found = await db
          .prepare(
            `SELECT id FROM users WHERE id IN (${placeholders(chosen)}) AND deactivated_at IS NULL AND ${visibleSql(viewer)}`,
          )
          .all(...chosen);
        if (found.length !== new Set(chosen).size) invalid(path, "unknown or deactivated person");
        return field.multiple ? chosen : (chosen[0] ?? null);
      }
      case "estimate": {
        const scale = await scales.get(viewer, field.scaleId as string);
        if (scale.kind === "numeric") {
          return typeof value === "number" && value >= 0
            ? value
            : invalid(path, `expected a number of ${scale.unit ?? "units"}`);
        }
        return typeof value === "string" && scale.values.some((item) => item.id === value)
          ? value
          : invalid(path, `expected a value of the scale ${scale.name}`);
      }
      case "dimension": {
        const dimension = (await db
          .prepare("SELECT kind, source, multiple FROM dimensions WHERE id = ?")
          .get(field.dimensionId)) as { kind: string; source: string | null; multiple: number } | undefined;
        if (!dimension) return invalid(path, "unknown dimension");
        const chosen = ids(value, dimension.multiple === 1);
        const table =
          dimension.kind === "list" ? "dimension_options" : dimension.source === "guilds" ? "guilds" : "feature_teams";
        const scope = dimension.kind === "list" ? "dimension_id = ?" : visibleSql(viewer);
        const found = await db
          .prepare(`SELECT id FROM ${table} WHERE id IN (${placeholders(chosen)}) AND ${scope}`)
          .all(...chosen, ...(dimension.kind === "list" ? [field.dimensionId] : []));
        if (found.length !== new Set(chosen).size) invalid(path, "unknown dimension value");
        return dimension.multiple === 1 ? chosen : (chosen[0] ?? null);
      }
    }
  }

  async function checkValues(
    viewer: UserRow,
    typeId: string,
    values: Record<string, FieldValue>,
    existing?: Record<string, FieldValue>,
  ) {
    const type = await service.get(viewer, typeId);
    const byKey = new Map(
      (await fields.list(viewer))
        .filter((field) => type.fieldIds.includes(field.id))
        .map((field) => [field.key, field]),
    );
    const result: Record<string, FieldValue> = {};
    for (const [key, value] of Object.entries(values)) {
      const field = byKey.get(key);
      if (!field) invalid(`values/${key}`, `the type ${type.name} has no field "${key}"`);
      // An existing literal is retained for old clients. New links and files must go through a purpose-checked endpoint.
      if (field && type.documentFieldIds?.includes(field.id) && value !== existing?.[key]) {
        invalid(`values/${key}`, "Attach a file or link with this document purpose");
      }
      const checked = await checkValue(viewer, field as TicketField, value, `values/${key}`);
      if (checked !== null) result[key] = checked;
    }
    return result;
  }

  async function templateFields(typeId: string) {
    return (await db
      .prepare(
        `SELECT f.id,f.key,f.name,f.kind,tf.document_purpose FROM ticket_type_fields tf
       JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=? ORDER BY tf.position`,
      )
      .all(typeId)) as { id: string; key: string; name: string; kind: string; document_purpose: number }[];
  }
  function eligibleSections(fields: Awaited<ReturnType<typeof templateFields>>) {
    return eligibleDescriptionFields(
      fields,
      fields.filter((f) => f.document_purpose).map((f) => f.id),
    );
  }
  async function checkedSections(typeId: string, ids: string[]) {
    const available = new Set(eligibleSections(await templateFields(typeId)).map((f) => f.id));
    if (ids.some((id) => !available.has(id)))
      invalid("descriptionFieldIds", "choose unambiguous text fields of this type, excluding document bindings");
    return JSON.stringify(ids);
  }
  async function checkCoordinator(typeId: string, enabled: boolean | undefined) {
    if (
      enabled &&
      !(await templateFields(typeId)).some((field) => field.key === "coordinator" && field.kind === "person")
    )
      invalid("creatorAsCoordinator", "Add the coordinator field to this type first");
    return Number(enabled === true);
  }
  function hydrateTemplate(row: TemplateRow, fields: Awaited<ReturnType<typeof templateFields>>) {
    // Значения полей, убранных из типа, скрываются, но не стираются (как у тикетов, R-2.7).
    const keys = new Set(fields.map((f) => f.key));
    const selected = row.description_field_ids === null ? null : new Set(json<string[]>(row.description_field_ids, []));
    const sectionFields = eligibleSections(fields).filter((f) =>
      selected ? selected.has(f.id) : ["feature_goal", "work_scope"].includes(f.key),
    );
    const values = json<Record<string, FieldValue>>(row.field_values, {});
    const template: TicketTemplate = {
      id: row.id,
      typeId: row.type_id,
      name: row.name,
      description: row.description,
      descriptionFieldIds: sectionFields.map((f) => f.id),
      creatorAsCoordinator: row.creator_as_coordinator === 1 && keys.has("coordinator"),
      checklist: json<string[]>(row.checklist, []),
      tags: json<string[]>(row.tags, []),
      values: Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key))),
      system: row.is_system === 1,
    };
    // Do not copy document URLs stored before a field became a slot into newly created cards.
    const forCreation = { ...template.values };
    for (const field of fields) if (field.document_purpose) delete forCreation[field.key];
    return { template, sectionFields, forCreation };
  }

  async function visibleType(viewer: UserRow, id: string) {
    const row = (await db.prepare(`${select} WHERE id = ? AND ${visibleSql(viewer)}`).get(id)) as TypeRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Ticket type not found");
    return row;
  }

  const templateSelect =
    "SELECT id, type_id, name, description, description_field_ids, creator_as_coordinator, checklist, field_values, is_system, tags FROM ticket_templates";

  const service = {
    async list(viewer: UserRow) {
      return await hydrate(
        viewer,
        (await db
          .prepare(`${select} WHERE ${visibleSql(viewer)} ORDER BY is_system DESC, created_at, ${rowIdentity(db)}`)
          .all()) as TypeRow[],
      );
    },
    visibleType,
    async get(viewer: UserRow, id: string) {
      const row = await visibleType(viewer, id);
      return (await hydrate(viewer, [row]))[0] as TicketType;
    },
    async create(viewer: UserRow, input: TicketTypeInput) {
      const id = randomUUID();
      const now = Date.now();
      const key = systemKey(input.name, input.key, "type");
      try {
        await db.transaction(async () => {
          await db
            .prepare(
              `INSERT INTO ticket_types (id, key, name, color, icon, icon_color, activity_category, rollups, outcomes, is_system, is_test, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            )
            .run(
              id,
              key,
              input.name.trim(),
              input.color.toUpperCase(),
              input.icon,
              input.iconColor?.toUpperCase() ?? null,
              input.activityCategory ?? "task",
              JSON.stringify({ ...DEFAULT_ROLLUPS, ...input.rollups }),
              JSON.stringify(checkOutcomes(input.outcomes ?? DEFAULT_OUTCOMES)),
              createdAsTest(viewer),
              now,
              now,
            );
          await writeLinks(viewer, id, input);
          await createDefaultScheme(
            db,
            id,
            now,
            checkOutcomes(input.outcomes ?? DEFAULT_OUTCOMES).map((item) => item.key),
          );
        })();
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `A type named "${input.name.trim()}" or "${key}" already exists`);
        throw error;
      }
      return await service.get(viewer, id);
    },
    async update(viewer: UserRow, id: string, patch: Partial<TicketTypeInput>) {
      const current = await service.get(viewer, id);
      try {
        await db.transaction(async () => {
          const sets: [string, unknown][] = [];
          if (patch.name !== undefined) sets.push(["name", patch.name.trim()]);
          if (patch.color !== undefined) sets.push(["color", patch.color.toUpperCase()]);
          if (patch.icon !== undefined) sets.push(["icon", patch.icon]);
          if (patch.iconColor !== undefined) sets.push(["icon_color", patch.iconColor?.toUpperCase() ?? null]);
          if (patch.activityCategory !== undefined) {
            if (current.system) throw new AppError(400, "validation_failed", "System type categories are fixed");
            sets.push(["activity_category", patch.activityCategory]);
          }
          if (patch.rollups !== undefined)
            sets.push(["rollups", JSON.stringify({ ...current.rollups, ...patch.rollups })]);
          if (patch.outcomes !== undefined) {
            const outcomes = checkOutcomes(patch.outcomes);
            const used = (await outcomesInUse(db, id)).filter(
              (key) => !outcomes.some((outcome) => outcome.key === key),
            );
            if (used.length) {
              throw new AppError(409, "conflict", `Outcomes used by statuses cannot be removed: ${used.join(", ")}`);
            }
            sets.push(["outcomes", JSON.stringify(outcomes)]);
          }
          sets.push(["updated_at", Date.now()]);
          await db
            .prepare(`UPDATE ticket_types SET ${sets.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`)
            .run(...sets.map(([, value]) => value), id);
          await writeLinks(viewer, id, patch);
          // Новые настройки свёрток сразу действуют на тикеты типа и их предков (R-2.12, docs/adr/0016).
          if (patch.rollups !== undefined) await rollupService(db, treeStore(db), historyService(db)).recomputeType(id);
        })();
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `A type named "${patch.name?.trim()}" already exists`);
        throw error;
      }
      return await service.get(viewer, id);
    },
    /** Проверяет значения полей по набору полей типа (шаблоны, тикеты). */
    async checkValues(
      viewer: UserRow,
      typeId: string,
      values: Record<string, FieldValue>,
      existing?: Record<string, FieldValue>,
    ) {
      return await checkValues(viewer, typeId, values, existing);
    },
    async remove(viewer: UserRow, id: string) {
      if ((await service.get(viewer, id)).system) throw new AppError(409, "conflict", "Start types cannot be deleted");
      if (await db.prepare("SELECT 1 FROM tickets WHERE type_id = ? LIMIT 1").get(id)) {
        throw new AppError(409, "conflict", "The type has tickets; change their type first");
      }
      await db.prepare("DELETE FROM ticket_types WHERE id = ?").run(id);
    },

    async templates(viewer: UserRow, typeId: string) {
      await service.get(viewer, typeId);
      const fields = await templateFields(typeId);
      const rows = (await db
        .prepare(`${templateSelect} WHERE type_id = ? AND ${visibleSql(viewer)} ORDER BY position, lower(name)`)
        .all(typeId)) as TemplateRow[];
      return rows.map((row) => hydrateTemplate(row, fields).template);
    },
    async resolveTemplate(viewer: UserRow, id: string) {
      const row = (await db.prepare(`${templateSelect} WHERE id = ? AND ${visibleSql(viewer)}`).get(id)) as
        | TemplateRow
        | undefined;
      if (!row) throw new AppError(404, "not_found", "Template not found");
      await service.get(viewer, row.type_id);
      return hydrateTemplate(row, await templateFields(row.type_id));
    },
    async template(viewer: UserRow, id: string) {
      return (await service.resolveTemplate(viewer, id)).template;
    },
    async createTemplate(viewer: UserRow, typeId: string, input: TicketTemplateInput) {
      await service.get(viewer, typeId);
      const values = await checkValues(viewer, typeId, input.values ?? {});
      const id = randomUUID();
      const now = Date.now();
      const position = (
        (await db
          .prepare("SELECT coalesce(max(position), -1) + 1 AS next FROM ticket_templates WHERE type_id = ?")
          .get(typeId)) as {
          next: number;
        }
      ).next;
      try {
        await db
          .prepare(
            `INSERT INTO ticket_templates (id, type_id, name, description, checklist, field_values, position, is_system, is_test, created_at, updated_at, tags, description_field_ids, creator_as_coordinator)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            typeId,
            input.name.trim(),
            input.description ?? "",
            JSON.stringify((input.checklist ?? []).map((item) => item.trim())),
            JSON.stringify(values),
            position,
            createdAsTest(viewer),
            now,
            now,
            JSON.stringify(await canonicalTags(db, input.tags ?? [], viewer)),
            input.descriptionFieldIds === undefined ? null : await checkedSections(typeId, input.descriptionFieldIds),
            await checkCoordinator(typeId, input.creatorAsCoordinator),
          );
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `The type already has a template "${input.name.trim()}"`);
        throw error;
      }
      return await service.template(viewer, id);
    },
    async updateTemplate(viewer: UserRow, id: string, patch: Partial<TicketTemplateInput>) {
      const current = await service.template(viewer, id);
      const values =
        patch.values === undefined
          ? undefined
          : await checkValues(viewer, current.typeId, patch.values, current.values);
      try {
        const sets: [string, unknown][] = [];
        if (patch.name !== undefined) sets.push(["name", patch.name.trim()]);
        if (patch.tags !== undefined) sets.push(["tags", JSON.stringify(await canonicalTags(db, patch.tags, viewer))]);
        if (patch.description !== undefined) sets.push(["description", patch.description]);
        if (patch.creatorAsCoordinator !== undefined)
          sets.push(["creator_as_coordinator", await checkCoordinator(current.typeId, patch.creatorAsCoordinator)]);
        if (patch.descriptionFieldIds !== undefined)
          sets.push(["description_field_ids", await checkedSections(current.typeId, patch.descriptionFieldIds)]);
        if (patch.checklist !== undefined)
          sets.push(["checklist", JSON.stringify(patch.checklist.map((item) => item.trim()))]);
        if (values !== undefined) sets.push(["field_values", JSON.stringify(values)]);
        sets.push(["updated_at", Date.now()]);
        await db
          .prepare(`UPDATE ticket_templates SET ${sets.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`)
          .run(...sets.map(([, value]) => value), id);
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `The type already has a template "${patch.name?.trim()}"`);
        throw error;
      }
      return await service.template(viewer, id);
    },
    async removeTemplate(viewer: UserRow, id: string) {
      if ((await service.template(viewer, id)).system)
        throw new AppError(409, "conflict", "Start templates cannot be deleted");
      await db.prepare("DELETE FROM ticket_templates WHERE id = ?").run(id);
    },
  };
  return service;
}

export const typeRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const types = typeService(db);
  const tags = ["ticket-types"];

  app.get(
    "/api/v1/ticket-types",
    {
      schema: {
        tags,
        summary: "Ticket types",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: typeSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({ items: await types.list(requireAuth(request).user) }),
  );

  app.get(
    "/api/v1/ticket-types/:id",
    {
      schema: {
        tags,
        summary: "One ticket type",
        params: idParams,
        response: { 200: typeSchema, ...problemResponses },
      },
    },
    async (request) => await types.get(requireAuth(request).user, (request.params as { id: string }).id),
  );

  app.post(
    "/api/v1/ticket-types",
    {
      schema: {
        tags,
        summary: "Create a shared ticket type (project manager, lead or administrator)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "color", "icon"],
          properties: { ...typeInputProperties, key: { type: "string", maxLength: 40 } },
        },
        response: { 201: typeSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      if (!(await canEditTicketTypes(db, auth))) await requireAdministrator(request, db);
      const { user } = auth;
      const type = await types.create(user, request.body as TicketTypeInput);
      request.log.info({ adminId: user.id, typeId: type.id }, "Ticket type created");
      return reply.code(201).send(type);
    },
  );

  app.patch(
    "/api/v1/ticket-types/:id",
    {
      schema: {
        tags,
        summary: "Change a ticket type: name, color, icon, fields, rollups, subordination (superadmin, PM or lead)",
        params: idParams,
        body: { type: "object", additionalProperties: false, minProperties: 1, properties: typeInputProperties },
        response: { 200: typeSchema, ...problemResponses },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      if (!(await canEditTicketTypes(db, auth))) await requireAdministrator(request, db);
      return await types.update(
        auth.user,
        (request.params as { id: string }).id,
        request.body as Partial<TicketTypeInput>,
      );
    },
  );

  app.delete(
    "/api/v1/ticket-types/:id",
    {
      schema: {
        tags,
        summary: "Delete a custom ticket type (application administrator)",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = await requireAdministrator(request, db);
      await types.remove(user, (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );

  app.get(
    "/api/v1/ticket-types/subordination",
    {
      schema: {
        tags,
        summary: "Can a type be the parent of another in a space?",
        description:
          "Rules apply only in spaces that enabled them (off by default). Hierarchy itself arrives in YT-09.",
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["spaceId", "parentTypeId", "childTypeId"],
          properties: {
            spaceId: { type: "string", maxLength: 64 },
            parentTypeId: { type: "string", maxLength: 64 },
            childTypeId: { type: "string", maxLength: 64 },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["allowed", "enforced"],
            properties: { allowed: { type: "boolean" }, enforced: { type: "boolean" } },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const query = request.query as { spaceId: string; parentTypeId: string; childTypeId: string };
      const space = await requireVisibleSpace(db, user, query.spaceId);
      await types.get(user, query.parentTypeId);
      const child = await types.get(user, query.childTypeId);
      return {
        enforced: space.enforceSubordination,
        allowed: canBeParent(space.enforceSubordination, child.allowedParentTypeIds, query.parentTypeId),
      };
    },
  );

  // ---- шаблоны ----

  app.get(
    "/api/v1/ticket-types/:id/templates",
    {
      schema: {
        tags,
        summary: "Templates of a type",
        params: idParams,
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: templateSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await types.templates(requireAuth(request).user, (request.params as { id: string }).id),
    }),
  );

  app.post(
    "/api/v1/ticket-types/:id/templates",
    {
      schema: {
        tags,
        summary: "Add a template to a type (application administrator)",
        description: "Values are keyed by field system name and must fit the field kind and the type's field set.",
        params: idParams,
        body: { type: "object", additionalProperties: false, required: ["name"], properties: templateInputProperties },
        response: { 201: templateSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = await requireAdministrator(request, db);
      const template = await types.createTemplate(
        user,
        (request.params as { id: string }).id,
        request.body as TicketTemplateInput,
      );
      request.log.info({ adminId: user.id, templateId: template.id }, "Template created");
      return reply.code(201).send(template);
    },
  );

  app.get(
    "/api/v1/ticket-templates/:id",
    {
      schema: {
        tags,
        summary: "One template",
        params: idParams,
        response: { 200: templateSchema, ...problemResponses },
      },
    },
    async (request) => await types.template(requireAuth(request).user, (request.params as { id: string }).id),
  );

  app.patch(
    "/api/v1/ticket-templates/:id",
    {
      schema: {
        tags,
        summary: "Change a template (application administrator)",
        params: idParams,
        body: { type: "object", additionalProperties: false, minProperties: 1, properties: templateInputProperties },
        response: { 200: templateSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = await requireAdministrator(request, db);
      return await types.updateTemplate(
        user,
        (request.params as { id: string }).id,
        request.body as Partial<TicketTemplateInput>,
      );
    },
  );

  app.delete(
    "/api/v1/ticket-templates/:id",
    {
      schema: {
        tags,
        summary: "Delete a custom template (application administrator)",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = await requireAdministrator(request, db);
      await types.removeTemplate(user, (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );
};
