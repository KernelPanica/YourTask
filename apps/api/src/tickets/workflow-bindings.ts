import { emptyWorkflowTypeBindings, type WorkflowStatusBindings, type WorkflowTypeBindings } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

export const emptyStatusBindings = (): WorkflowStatusBindings => ({ review: null, queue: null, rework: null });
export async function workflowTypeBindings(db: Database, typeId: string) {
  const row = (await db
    .prepare("SELECT config_json,revision FROM workflow_type_bindings WHERE type_id=?")
    .get(typeId)) as { config_json: string; revision: number } | undefined;
  return {
    config: row ? (JSON.parse(row.config_json) as WorkflowTypeBindings) : emptyWorkflowTypeBindings(),
    revision: row?.revision ?? 0,
  };
}
export async function workflowSchemeBindings(db: Database, typeId: string, spaceId: string | null) {
  const rows = (await db
    .prepare(
      "SELECT id,space_id FROM status_schemes WHERE type_id=? AND (space_id IS NULL OR space_id=?) ORDER BY CASE WHEN space_id IS NULL THEN 1 ELSE 0 END",
    )
    .all(typeId, spaceId)) as { id: string; space_id: string | null }[];
  const scheme = rows[0];
  if (!scheme) throw new AppError(422, "validation_failed", "Configure a status scheme first");
  const row = (await db
    .prepare("SELECT roles_json,revision FROM workflow_scheme_bindings WHERE scheme_id=?")
    .get(scheme.id)) as { roles_json: string; revision: number } | undefined;
  return {
    schemeId: scheme.id,
    inherited: spaceId !== null && scheme.space_id === null,
    statuses: row ? (JSON.parse(row.roles_json) as WorkflowStatusBindings) : emptyStatusBindings(),
    revision: row?.revision ?? 0,
  };
}
export async function workflowFieldKey(
  db: Database,
  typeId: string,
  fieldId: string | null | undefined,
  optionIds: readonly string[] = [],
) {
  if (!fieldId) return null;
  // A field editor can replace options while older tickets still refer to their IDs.
  const options = optionIds.length
    ? ` AND f.kind='list' AND (SELECT COUNT(*) FROM ticket_field_options o WHERE o.field_id=f.id AND o.id IN (${optionIds.map(() => "?").join(",")}))=${optionIds.length}`
    : "";
  const field = (await db
    .prepare(
      `SELECT f.key FROM ticket_fields f JOIN ticket_type_fields tf ON tf.field_id=f.id WHERE tf.type_id=? AND f.id=?${options}`,
    )
    .get(typeId, fieldId, ...optionIds)) as { key: string } | undefined;
  return field?.key ?? null;
}
type ReviewSubject = { typeId: string; values: Record<string, unknown> };
export async function reviewForWorkflow(db: Database, ticket: ReviewSubject, config: WorkflowTypeBindings) {
  const { review } = config;
  const key = review
    ? await workflowFieldKey(db, ticket.typeId, review.fieldId, [review.requiredOptionId, review.skippedOptionId])
    : null;
  if (!key || !review) return { key: null, state: { required: true, skipped: false } };
  const value = ticket.values[key];
  return {
    key,
    state: {
      required: value === review.requiredOptionId,
      skipped: config.feature && value === review.skippedOptionId,
    },
  };
}
export async function workflowReview(db: Database, ticket: ReviewSubject) {
  const { config } = await workflowTypeBindings(db, ticket.typeId);
  return (await reviewForWorkflow(db, ticket, config)).state;
}
/** Explicit source IDs from the edited form are the only mapping authority. Deleted bindings become unassigned. */
export async function remapWorkflowSchemeBindings(
  db: Database,
  sourceSchemeId: string,
  targetSchemeId: string,
  mapping: ReadonlyMap<string, string | null>,
) {
  const row = (await db
    .prepare("SELECT roles_json FROM workflow_scheme_bindings WHERE scheme_id=?")
    .get(sourceSchemeId)) as { roles_json: string } | undefined;
  if (!row) return;
  const previous = JSON.parse(row.roles_json) as WorkflowStatusBindings;
  const statuses = Object.fromEntries(
    Object.entries(previous).map(([role, id]) => [role, id && mapping.has(id) ? mapping.get(id) : id]),
  ) as WorkflowStatusBindings;
  // Removing a status never silently retargets a business action.
  for (const role of Object.keys(statuses) as (keyof WorkflowStatusBindings)[]) {
    const id = statuses[role];
    if (id && !(await db.prepare("SELECT 1 FROM scheme_statuses WHERE id=? AND scheme_id=?").get(id, targetSchemeId)))
      statuses[role] = null;
  }
  await db
    .prepare(
      "INSERT INTO workflow_scheme_bindings(scheme_id,roles_json,revision) VALUES(?,?,1) ON CONFLICT(scheme_id) DO UPDATE SET roles_json=excluded.roles_json,revision=workflow_scheme_bindings.revision+1",
    )
    .run(targetSchemeId, JSON.stringify(statuses));
}
