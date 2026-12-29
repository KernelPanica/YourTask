import { emptyWorkflowTypeBindings, type WorkflowSectionBinding } from "@yourtask/contracts";
import type { Database } from "../db/index.js";

/** One-time compatibility import. Names and legacy IDs are deliberately isolated from request-time rules. */
export async function upgradeWorkflowBindings(db: Database) {
  const marker = "workflow-bindings-v1";
  if (await db.prepare("SELECT 1 FROM task_data_upgrades WHERE id=?").get(marker)) return;
  await db.transaction(async () => {
    const claimed = await db.prepare("INSERT INTO task_data_upgrades(id) VALUES(?) ON CONFLICT DO NOTHING").run(marker);
    if (!claimed.changes) return;
    const types = (await db.prepare("SELECT id,key FROM ticket_types").all()) as { id: string; key: string }[];
    const fields = (await db.prepare("SELECT id,key FROM ticket_fields").all()) as { id: string; key: string }[];
    const options = (await db
      .prepare(
        "SELECT o.id,o.field_id FROM ticket_field_options o JOIN ticket_fields f ON f.id=o.field_id WHERE f.kind='list'",
      )
      .all()) as {
      id: string;
      field_id: string;
    }[];
    const optionField = new Map(options.map((option) => [option.id, option.field_id]));
    const cause = (await db.prepare("SELECT id FROM link_types WHERE key='causes'").get()) as
      | { id: string }
      | undefined;
    const field = (key: string) => fields.find((f) => f.key === key)?.id ?? null;
    for (const type of types) {
      const config = emptyWorkflowTypeBindings();
      const attached = (await db.prepare("SELECT field_id FROM ticket_type_fields WHERE type_id=?").all(type.id)) as {
        field_id: string;
      }[];
      const own = (key: string) => {
        const id = field(key);
        return id && attached.some((f) => f.field_id === id) ? id : null;
      };
      config.feature = type.key === "story";
      config.bugTypeId = types.find((t) => t.key === "bug")?.id ?? null;
      config.goalTypeId = types.find((t) => t.key === "goal")?.id ?? null;
      config.causeLinkTypeId = cause?.id ?? null;
      config.teamFieldId = own("team");
      config.streamsFieldId = own("stream");
      const review = own("test_required");
      if (
        review &&
        optionField.get("field-test-required-yes") === review &&
        optionField.get("field-test-required-no") === review
      )
        config.review = {
          fieldId: review,
          requiredOptionId: "field-test-required-yes",
          skippedOptionId: "field-test-required-no",
        };
      const decision = own("bug_decision");
      const choices = {
        before_acceptance: "field-bug-decision-before",
        later: "field-bug-decision-later",
        wont_fix: "field-bug-decision-wont-fix",
      };
      if (decision && Object.values(choices).every((id) => optionField.get(id) === decision))
        config.decision = { fieldId: decision, options: choices };
      const severity = own("severity");
      if (severity)
        config.severity = {
          fieldId: severity,
          blockingOptionIds: ["field-severity-critical", "field-severity-blocker"].filter(
            (id) => optionField.get(id) === severity,
          ),
        };
      if (type.key === "bug") {
        const aliases = [
          ["summary", "краткое описание", "summary"],
          ["steps", "шаги воспроизведения", "steps to reproduce"],
          ["expected", "ожидаемый результат", "expected result"],
          ["actual", "фактический результат", "actual result"],
          ["materials", "материалы", "materials"],
        ];
        config.reportSections = aliases.map(([id, ...headings]) => ({
          id: id!,
          fieldId: null,
          headings,
          placeholder: id === "materials" ? "Скриншоты, видео, логи, сборка." : null,
        })) as WorkflowSectionBinding[];
        config.evidenceSectionId = "materials";
      }
      if (config.feature)
        config.owner = { sources: ["customer", "team_lead"], teamKind: "design_guild", ambiguity: "first" };
      await db
        .prepare(
          "INSERT INTO workflow_type_bindings(type_id,config_json,revision) VALUES(?,?,1) ON CONFLICT DO NOTHING",
        )
        .run(type.id, JSON.stringify(config));
    }
    const schemes = (await db.prepare("SELECT id FROM status_schemes").all()) as { id: string }[];
    for (const scheme of schemes) {
      const statuses = (await db
        .prepare("SELECT id,name FROM scheme_statuses WHERE scheme_id=? ORDER BY position")
        .all(scheme.id)) as { id: string; name: string }[];
      const named = (name: string) => statuses.find((s) => s.name === name)?.id ?? null;
      await db
        .prepare(
          "INSERT INTO workflow_scheme_bindings(scheme_id,roles_json,revision) VALUES(?,?,1) ON CONFLICT DO NOTHING",
        )
        .run(scheme.id, JSON.stringify({ review: named("Test"), queue: named("Backlog"), rework: named("To Do") }));
    }
  })();
}
