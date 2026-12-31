import type { FastifyPluginAsync } from "fastify";
import {
  WORKFLOW_STATUS_ROLES,
  type WorkflowBindingOptions,
  type WorkflowBindingsView,
  type WorkflowStatusBindings,
  type WorkflowTypeBindings,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAdministrator } from "../access/administrator.js";
import { typeService } from "../ticket-types/types.js";
import { fieldService } from "../ticket-types/fields.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { recordSecurityEvent } from "../security/audit.js";
import { AppError } from "../errors.js";
import { workflowSchemeBindings, workflowTypeBindings } from "./workflow-bindings.js";

const invalid = (field: string, message: string): never => {
  throw new AppError(400, "validation_failed", "Invalid workflow bindings", [{ field, message }]);
};
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;

export function validateWorkflowBindings(
  config: WorkflowTypeBindings,
  statuses: WorkflowStatusBindings,
  options: WorkflowBindingOptions,
  statusIds: ReadonlySet<string>,
) {
  const problems: { field: string; message: string }[] = [];
  const check = (test: unknown, field: string, message: string) => {
    if (!test) problems.push({ field, message });
  };
  if (!object(config) || !object(statuses)) return [{ field: "type", message: "Choose structured bindings" }];
  check(
    Object.keys(config).every((k) =>
      [
        "feature",
        "bugTypeId",
        "goalTypeId",
        "causeLinkTypeId",
        "review",
        "decision",
        "severity",
        "teamFieldId",
        "streamsFieldId",
        "reportSections",
        "evidenceSectionId",
        "owner",
      ].includes(k),
    ),
    "type",
    "Unknown workflow setting",
  );
  check(typeof config.feature === "boolean", "feature", "Choose whether this type has a feature owner");
  for (const key of ["bugTypeId", "goalTypeId"] as const)
    check(
      config[key] === null || options.types.some((t) => t.id === config[key]),
      key,
      "Choose an available ticket type",
    );
  check(
    config.causeLinkTypeId === null || options.links.some((l) => l.id === config.causeLinkTypeId),
    "causeLinkTypeId",
    "Choose an available link type",
  );
  for (const key of ["teamFieldId", "streamsFieldId"] as const)
    check(
      config[key] === null ||
        options.fields.some(
          (f) =>
            f.id === config[key] &&
            f.kind === "dimension" &&
            f.dimensionSource === (key === "teamFieldId" ? "feature_teams" : "guilds"),
        ),
      key,
      "Choose a field of this type",
    );
  const exact = (value: unknown, keys: string[], field: string) =>
    check(object(value) && Object.keys(value).every((key) => keys.includes(key)), field, "Unknown binding setting");
  if (config.review !== null) exact(config.review, ["fieldId", "requiredOptionId", "skippedOptionId"], "review");
  if (config.decision !== null) {
    exact(config.decision, ["fieldId", "options"], "decision");
    exact(config.decision?.options, ["before_acceptance", "later", "wont_fix"], "decision.options");
  }
  if (config.severity !== null) exact(config.severity, ["fieldId", "blockingOptionIds"], "severity");
  exact(config.owner, ["sources", "teamKind", "ambiguity"], "owner");
  const list = (binding: unknown, key: string, optionIds: unknown[]) => {
    const field = object(binding)
      ? options.fields.find((f) => f.id === binding.fieldId && f.kind === "list")
      : undefined;
    check(!!field, key, "Choose a list field of this type");
    check(
      optionIds.length > 0 && optionIds.every((v) => id(v) && field?.options.some((o) => o.id === v)),
      key,
      "Choose options belonging to the selected field",
    );
    check(new Set(optionIds).size === optionIds.length, key, "Choose distinct options");
  };
  if (config.review !== null)
    list(config.review, "review", [config.review?.requiredOptionId, config.review?.skippedOptionId]);
  if (config.decision !== null)
    list(
      config.decision,
      "decision",
      ["before_acceptance", "later", "wont_fix"].map(
        (k) => config.decision?.options?.[k as keyof NonNullable<WorkflowTypeBindings["decision"]>["options"]],
      ),
    );
  if (config.severity !== null) {
    check(
      Array.isArray(config.severity?.blockingOptionIds) && config.severity.blockingOptionIds.length <= 100,
      "severity",
      "Choose severity options",
    );
    if (Array.isArray(config.severity?.blockingOptionIds) && config.severity.blockingOptionIds.length)
      list(config.severity, "severity", config.severity.blockingOptionIds);
    else
      check(
        options.fields.some((f) => f.id === config.severity?.fieldId && f.kind === "list"),
        "severity",
        "Choose a list field",
      );
  }
  const sections = Array.isArray(config.reportSections) ? config.reportSections : [];
  check(
    Array.isArray(config.reportSections) && sections.length <= 20,
    "reportSections",
    "Choose up to 20 report sections",
  );
  const seen = new Set<string>();
  for (const section of sections) {
    if (!object(section)) {
      check(false, "reportSections", "Choose structured sections");
      continue;
    }
    exact(section, ["id", "fieldId", "headings", "placeholder"], "reportSections");
    check(id(section.id) && !seen.has(section.id), "reportSections", "Choose unique stable section IDs");
    seen.add(section.id);
    check(
      section.fieldId === null || options.fields.some((f) => f.id === section.fieldId && f.kind === "text"),
      "reportSections",
      "Choose a text field",
    );
    check(
      Array.isArray(section.headings) &&
        section.headings.length <= 10 &&
        section.headings.every((h) => typeof h === "string" && h.trim() && h.length <= 120),
      "reportSections",
      "Choose section heading aliases",
    );
    check(
      section.fieldId !== null || (Array.isArray(section.headings) && section.headings.length > 0),
      "reportSections",
      "Bind a text field or a description section",
    );
    check(
      section.placeholder === null || (typeof section.placeholder === "string" && section.placeholder.length <= 500),
      "reportSections",
      "Use a short optional placeholder",
    );
  }
  check(
    config.evidenceSectionId === null || sections.some((s) => object(s) && s.id === config.evidenceSectionId),
    "evidenceSectionId",
    "Choose a report section for attachment fallback",
  );
  const owner = config.owner;
  check(
    object(owner) &&
      Array.isArray(owner.sources) &&
      owner.sources.length <= 3 &&
      owner.sources.every((s) => ["assignees", "customer", "team_lead", "none"].includes(s)) &&
      new Set(owner.sources).size === owner.sources.length &&
      (!owner.sources.some((s) => s === "none" || s === "assignees") || owner.sources.length === 1),
    "owner.sources",
    "Choose an ordered list of owner sources",
  );
  check(
    object(owner) && ["design_guild", "guild", "feature_team"].includes(owner.teamKind),
    "owner.teamKind",
    "Choose a team type",
  );
  check(
    object(owner) && ["first", "empty"].includes(owner.ambiguity),
    "owner.ambiguity",
    "Choose how to handle multiple distinct owners",
  );
  for (const role of WORKFLOW_STATUS_ROLES)
    check(
      statuses[role] === null || statusIds.has(statuses[role]!),
      `statuses.${role}`,
      "Choose a status from this exact scheme",
    );
  check(
    Object.keys(statuses).every((k) => (WORKFLOW_STATUS_ROLES as readonly string[]).includes(k)),
    "statuses",
    "Choose supported semantic roles",
  );
  return problems;
}

export const workflowBindingsRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const types = typeService(db),
    fields = fieldService(db);
  const url = "/api/v1/ticket-types/:typeId/workflow-bindings";
  async function context(request: Parameters<typeof requireAdministrator>[0]) {
    const auth = await requireAdministrator(request, db);
    const { typeId } = request.params as { typeId: string };
    const type = await types.get(auth.user, typeId);
    const requested = (request.query as { spaceId?: string }).spaceId;
    const space = requested ? (await requireVisibleSpace(db, auth.user, requested)).id : null;
    const scheme = await workflowSchemeBindings(db, typeId, space);
    const config = await workflowTypeBindings(db, typeId);
    const allFields = await fields.list(auth.user);
    const dimensions = (await db.prepare("SELECT id,source FROM dimensions").all()) as { id: string; source: string }[];
    const available = await types.list(auth.user);
    const links = (await db
      .prepare("SELECT id,name FROM link_types WHERE is_test=0 OR is_test=? ORDER BY name,id")
      .all(Number(auth.user.isTest))) as { id: string; name: string }[];
    const options: WorkflowBindingOptions = {
      fields: allFields
        .filter((f) => type.fieldIds.includes(f.id))
        .map((f) => ({
          id: f.id,
          key: f.key,
          name: f.name,
          kind: f.kind,
          dimensionSource: dimensions.find((d) => d.id === f.dimensionId)?.source,
          options: f.options.map(({ id, label }) => ({ id, label })),
        })),
      types: available.map((t) => ({ id: t.id, name: t.name })),
      links,
    };
    const rows = (await db.prepare("SELECT id FROM scheme_statuses WHERE scheme_id=?").all(scheme.schemeId)) as {
      id: string;
    }[];
    return { user: auth.user, typeId, scheme, config, options, statusIds: new Set(rows.map((r) => r.id)) };
  }
  app.get(url, async (request, reply) => {
    const c = await context(request);
    reply.header("Cache-Control", "private, no-store");
    return {
      type: c.config.config,
      statuses: c.scheme.statuses,
      typeRevision: c.config.revision,
      schemeRevision: c.scheme.revision,
      schemeId: c.scheme.schemeId,
      inherited: c.scheme.inherited,
      canEdit: true,
      options: c.options,
      problems: validateWorkflowBindings(c.config.config, c.scheme.statuses, c.options, c.statusIds),
    } satisfies WorkflowBindingsView;
  });
  app.put(url, { bodyLimit: 128000 }, async (request) => {
    const c = await context(request);
    const body = request.body as WorkflowBindingsView;
    if (!object(body) || !Number.isSafeInteger(body.typeRevision) || !Number.isSafeInteger(body.schemeRevision))
      return invalid("revision", "Reload workflow settings");
    if (body.schemeId !== c.scheme.schemeId)
      return invalid("schemeId", "The effective scheme changed; reload settings");
    const problems = validateWorkflowBindings(body.type, body.statuses, c.options, c.statusIds);
    if (problems.length) throw new AppError(400, "validation_failed", "Invalid workflow bindings", problems);
    return db.transaction(async () => {
      const conflict = () => new AppError(409, "version_conflict", "Workflow bindings changed; reload before saving");
      const typeJson = JSON.stringify(body.type),
        rolesJson = JSON.stringify(body.statuses);
      const typeResult = c.config.revision
        ? await db
            .prepare(
              "UPDATE workflow_type_bindings SET config_json=?,revision=revision+1 WHERE type_id=? AND revision=?",
            )
            .run(typeJson, c.typeId, body.typeRevision)
        : body.typeRevision === 0
          ? await db
              .prepare(
                "INSERT INTO workflow_type_bindings(type_id,config_json,revision) VALUES(?,?,1) ON CONFLICT DO NOTHING",
              )
              .run(c.typeId, typeJson)
          : null;
      if (!typeResult?.changes) throw conflict();
      const statusResult = c.scheme.revision
        ? await db
            .prepare(
              "UPDATE workflow_scheme_bindings SET roles_json=?,revision=revision+1 WHERE scheme_id=? AND revision=?",
            )
            .run(rolesJson, c.scheme.schemeId, body.schemeRevision)
        : body.schemeRevision === 0
          ? await db
              .prepare(
                "INSERT INTO workflow_scheme_bindings(scheme_id,roles_json,revision) VALUES(?,?,1) ON CONFLICT DO NOTHING",
              )
              .run(c.scheme.schemeId, rolesJson)
          : null;
      if (!statusResult?.changes) throw conflict();
      await recordSecurityEvent(db, c.user, "workflow.bindings", {
        typeId: c.typeId,
        schemeId: c.scheme.schemeId,
        typeRevision: body.typeRevision + 1,
        schemeRevision: body.schemeRevision + 1,
      });
      return { typeRevision: body.typeRevision + 1, schemeRevision: body.schemeRevision + 1 };
    })();
  });
};
