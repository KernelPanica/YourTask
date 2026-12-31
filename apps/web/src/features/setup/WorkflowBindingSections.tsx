import { useId, useState, type ReactNode } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { WorkflowBindingOptions, WorkflowTypeBindings } from "@yourtask/contracts";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";

export function RuleSection({ label, summary, children }: { label: string; summary: string; children: ReactNode }) {
  return (
    <details className="workflow-rule">
      <summary>
        <span>{label}</span>
        <small>{summary}</small>
        <CaretDown size={16} aria-hidden="true" />
      </summary>
      <div className="workflow-rule-body">{children}</div>
    </details>
  );
}

type Patch = (changes: Partial<WorkflowTypeBindings>) => void;

export function OwnerRules({ type, patch }: { type: WorkflowTypeBindings; patch: Patch }) {
  const ru = useI18n().locale === "ru";
  const { owner } = type;
  const order = owner.sources.join(",");
  const choices = [
    ["assignees", ru ? "Все активные исполнители" : "All active assignees"],
    ["none", ru ? "Оставить пустым" : "Leave empty"],
    ["customer", ru ? "Заказчик" : "Customer"],
    ["team_lead", ru ? "Руководитель команды" : "Team lead"],
    ["customer,team_lead", ru ? "Заказчик, затем руководитель" : "Customer, then team lead"],
    ["team_lead,customer", ru ? "Руководитель, затем заказчик" : "Team lead, then customer"],
  ] as const;
  const teams = [
    ["design_guild", ru ? "Колодец геймдизайна" : "Game design guild"],
    ["guild", ru ? "Любой колодец" : "Any guild"],
    ["feature_team", ru ? "Фичекоманда" : "Feature team"],
  ] as const;
  return (
    <RuleSection
      label={ru ? "Владелец фичи" : "Feature owner"}
      summary={type.feature ? (choices.find(([id]) => id === (order || "none"))?.[1] ?? "") : ru ? "Выключено" : "Off"}
    >
      <label className="checkbox-inline">
        <input type="checkbox" checked={type.feature} onChange={(e) => patch({ feature: e.target.checked })} />
        {ru ? "Назначать владельца для этого типа" : "Enable a feature owner for this type"}
      </label>
      {type.feature && (
        <div className="workflow-grid">
          <Select
            label={ru ? "Кто отвечает за фичу" : "Feature responsibility"}
            hint={
              order === "assignees"
                ? ru
                  ? "Каждый исполнитель получает уведомления и может принять решение по багу. Без исполнителей владелец не задан."
                  : "Every active assignee is notified and can decide on bugs. With no assignees the feature has no owner."
                : ru
                  ? "Единственный активный исполнитель автоматически становится владельцем."
                  : "A sole active assignee automatically owns the feature."
            }
            value={order || "none"}
            onChange={(e) => patch({ owner: { ...owner, sources: e.target.value.split(",") as typeof owner.sources } })}
          >
            {choices.map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </Select>
          {owner.sources.includes("team_lead") && (
            <>
              <Select
                label={ru ? "Откуда брать руководителя" : "Source of team leads"}
                value={owner.teamKind}
                onChange={(e) => patch({ owner: { ...owner, teamKind: e.target.value as typeof owner.teamKind } })}
              >
                {teams.map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </Select>
              <Select
                label={ru ? "Если руководителей несколько" : "If there are several leads"}
                value={owner.ambiguity}
                onChange={(e) => patch({ owner: { ...owner, ambiguity: e.target.value as typeof owner.ambiguity } })}
              >
                <option value="empty">{ru ? "Оставить пустым" : "Leave empty"}</option>
                <option value="first">{ru ? "Первый по ID команды" : "First by team ID"}</option>
              </Select>
            </>
          )}
        </div>
      )}
    </RuleSection>
  );
}

export function ReportSections({
  type,
  fields,
  patch,
}: {
  type: WorkflowTypeBindings;
  fields: WorkflowBindingOptions["fields"];
  patch: Patch;
}) {
  const ru = useI18n().locale === "ru";
  const { reportSections, evidenceSectionId } = type;
  const hint = useId();
  const [opened, setOpened] = useState<string | null>(reportSections[0]?.id ?? null);
  const update = (id: string, data: Partial<WorkflowTypeBindings["reportSections"][number]>) =>
    patch({
      reportSections: reportSections.map((s) => (s.id === id ? { ...s, ...data } : s)),
    });
  const sectionName = (i: number) => {
    const section = reportSections[i]!;
    return (
      section.headings.find((h) => h.trim()) ||
      fields.find((f) => f.id === section.fieldId)?.name ||
      (ru ? "Раздел " : "Section ") + (i + 1)
    );
  };
  return (
    <RuleSection
      label={ru ? "Разделы отчёта о баге" : "Bug report sections"}
      summary={
        reportSections.length
          ? (ru ? "Разделов — " : "Sections: ") + reportSections.length
          : ru
            ? "Нет разделов"
            : "No sections"
      }
    >
      <p className="workflow-help" id={hint}>
        {ru
          ? "Каждый заголовок пишите с новой строки. Если выбираете текстовое поле, проверка будет использовать его вместо раздела описания."
          : "Enter one heading per line. Choosing a text field makes the rule check that field instead of the description."}
      </p>
      <div>
        {reportSections.map((section, i) => (
          <section className="workflow-report-item" key={section.id}>
            <h3>
              <button
                type="button"
                className="workflow-report-toggle"
                onClick={() => setOpened(opened === section.id ? null : section.id)}
                aria-expanded={opened === section.id}
                aria-controls={hint + "-" + i}
              >
                <span>
                  {i + 1}. {sectionName(i)}
                </span>
                <CaretDown size={16} aria-hidden="true" />
              </button>
            </h3>
            <div hidden={opened !== section.id} id={hint + "-" + i}>
              <div className="workflow-section-row">
                <div className="workflow-grid workflow-grid-pair">
                  <div className="ui-field">
                    <label className="ui-field__label" htmlFor={hint + "-headings-" + i}>
                      {ru ? "Заголовки в описании" : "Description headings"}
                    </label>
                    <textarea
                      id={hint + "-headings-" + i}
                      className="ui-input"
                      aria-describedby={hint}
                      rows={2}
                      value={section.headings.join("\n")}
                      onChange={(e) => update(section.id, { headings: e.target.value.split("\n") })}
                    />
                  </div>
                  <Select
                    label={ru ? "Текстовое поле" : "Text field"}
                    value={section.fieldId ?? ""}
                    onChange={(e) => update(section.id, { fieldId: e.target.value || null })}
                  >
                    <option value="">{ru ? "Проверять описание" : "Check the description"}</option>
                    {fields
                      .filter((f) => f.kind === "text")
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                  </Select>
                </div>
                <Input
                  label={
                    ru
                      ? "Текст подсказки, который не считается ответом"
                      : "Prompt text that does not count as an answer"
                  }
                  maxLength={500}
                  value={section.placeholder ?? ""}
                  onChange={(e) => update(section.id, { placeholder: e.target.value || null })}
                />
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={(ru ? "Убрать раздел " : "Remove section ") + sectionName(i)}
                    onClick={() =>
                      patch({
                        reportSections: reportSections.filter((s) => s.id !== section.id),
                        evidenceSectionId: evidenceSectionId === section.id ? null : evidenceSectionId,
                      })
                    }
                  >
                    {ru ? "Убрать раздел" : "Remove section"}
                  </Button>
                </div>
              </div>
            </div>
          </section>
        ))}
      </div>
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={reportSections.length >= 20}
          onClick={() => {
            const id = crypto.randomUUID();
            setOpened(id);
            patch({
              reportSections: [...reportSections, { id, fieldId: null, headings: [], placeholder: null }],
            });
          }}
        >
          {ru ? "Добавить раздел" : "Add section"}
        </Button>
      </div>
      {reportSections.length > 0 && (
        <Select
          label={ru ? "Какой раздел можно заменить вложением" : "Section that an attachment can replace"}
          value={evidenceSectionId ?? ""}
          onChange={(e) => patch({ evidenceSectionId: e.target.value || null })}
        >
          <option value="">{ru ? "Никакой" : "None"}</option>
          {reportSections.map((s, i) => (
            <option key={s.id} value={s.id}>
              {sectionName(i)}
            </option>
          ))}
        </Select>
      )}
    </RuleSection>
  );
}
