import { useEffect, useState } from "react";
import { OwnerRules, RuleSection, ReportSections } from "./WorkflowBindingSections";
import "./workflow-bindings.css";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WORKFLOW_STATUS_ROLES, type WorkflowBindingsView } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import { useScheme } from "../../api/hooks";
import { Button, Card, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { PageHeader, Notice, useErrorText } from "../directory/shared";

export function WorkflowBindingsPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const space = params.get("space");
  const path = `/api/v1/ticket-types/${encodeURIComponent(id)}/workflow-bindings${space ? `?spaceId=${encodeURIComponent(space)}` : ""}`;
  const query = useQuery({
    queryKey: ["workflow-bindings", id, space],
    queryFn: () => api<WorkflowBindingsView>(path),
  });
  const scheme = useScheme(id, space);
  const { locale } = useI18n();
  if (query.isPending || scheme.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} />;
  if (scheme.isError) return <ErrorState error={scheme.error} />;
  const typeName = query.data.options.types.find((type) => type.id === id)?.name;
  return (
    <section className="page workflow-page">
      <PageHeader
        back={`/types/${id}/scheme${space ? `?space=${encodeURIComponent(space)}` : ""}`}
        title={
          locale === "ru"
            ? typeName
              ? "Правила типа «" + typeName + "»"
              : "Правила типа"
            : typeName
              ? typeName + " workflow bindings"
              : "Workflow bindings"
        }
      />
      <Bindings key={path} initial={query.data} path={path} scoped={!!space} statuses={scheme.data.statuses} />
    </section>
  );
}
function Bindings({
  initial,
  path,
  scoped,
  statuses,
}: {
  initial: WorkflowBindingsView;
  path: string;
  scoped: boolean;
  statuses: { id: string; name: string }[];
}) {
  const [baseline, setBaseline] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const dirty =
    JSON.stringify(draft.type) !== JSON.stringify(baseline.type) ||
    JSON.stringify(draft.statuses) !== JSON.stringify(baseline.statuses);
  useEffect(() => {
    if (!dirty) return;
    const warning = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warning);
    return () => window.removeEventListener("beforeunload", warning);
  }, [dirty]);
  const { locale } = useI18n(),
    client = useQueryClient(),
    errorText = useErrorText();
  const ru = locale === "ru";
  const patch = (changes: Partial<WorkflowBindingsView["type"]>) =>
    setDraft({ ...draft, type: { ...draft.type, ...changes } });
  const save = useMutation({
    mutationFn: async () => {
      const type = {
        ...draft.type,
        reportSections: draft.type.reportSections.map((section) => ({
          ...section,
          headings: section.headings.map((value) => value.trim()).filter(Boolean),
        })),
      };
      const { schemeId, schemeRevision, typeRevision, statuses } = draft;
      const revisions = await api<Pick<WorkflowBindingsView, "typeRevision" | "schemeRevision">>(path, {
        method: "PUT",
        body: JSON.stringify({ schemeId, schemeRevision, typeRevision, statuses, type }),
      });
      return { ...draft, type, ...revisions, problems: [] };
    },
    onSuccess: async (saved) => {
      setBaseline(saved);
      setDraft(saved);
      await Promise.all(
        [["workflow-bindings"], ["ticket-types"], ["tickets"], ["boards"]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  const unassigned = ru ? "Не назначено" : "Unassigned";
  const nameOf = (id?: string | null) => initial.options.fields.find((f) => f.id === id)?.name ?? unassigned;
  const labelsForDecision = ru
    ? { before_acceptance: "До приёмки", later: "Доработать позже", wont_fix: "Без исправления" }
    : { before_acceptance: "Before acceptance", later: "Fix later", wont_fix: "Won’t fix" };
  const errors = save.error instanceof ApiError ? save.error.problem?.errors : undefined;
  const problems = errors ?? (baseline.problems.length && !dirty ? baseline.problems : []);
  const issue = (field: string) => {
    const part = field.split(".")[0] ?? "";
    if (part === "statuses") return ru ? "Выберите статусы из этой схемы." : "Choose statuses from this scheme.";
    if (part === "owner" || part === "feature")
      return ru ? "Проверьте, как выбирается владелец." : "Check the owner rule.";
    if (part === "reportSections" || part === "evidenceSectionId")
      return ru
        ? "Укажите заголовки или текстовое поле для каждого раздела."
        : "Set headings or a text field for each section.";
    if (part === "review")
      return ru
        ? "Выберите разные варианты для обязательной проверки и отказа от неё."
        : "Choose separate values for required and skipped reviews.";
    if (part === "decision" || part === "severity")
      return ru ? "Проверьте поле решения и варианты критичности бага." : "Check bug decisions and severity options.";
    if (part === "teamFieldId" || part === "streamsFieldId")
      return ru ? "Проверьте привязки колодца и фичекоманды." : "Check team and guild fields.";
    return ru ? "Проверьте типы и связи карточек." : "Check card types and links.";
  };
  const field = (
    label: string,
    value: string | null,
    onChange: (id: string | null) => void,
    kind?: string,
    source?: string,
  ) => (
    <Select label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{ru ? "Не назначено" : "Unassigned"}</option>
      {initial.options.fields
        .filter((f) => (!kind || f.kind === kind) && (!source || f.dimensionSource === source))
        .map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
    </Select>
  );
  const option = (label: string, fieldId: string, value: string, onChange: (id: string) => void) => (
    <Select key={label} label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{ru ? "Выберите вариант" : "Choose an option"}</option>
      {initial.options.fields
        .find((f) => f.id === fieldId)
        ?.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
    </Select>
  );
  return (
    <Card className="workflow-panel">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (initial.canEdit && dirty && !save.isPending) save.mutate();
        }}
      >
        <fieldset className="workflow-fields" disabled={!initial.canEdit || save.isPending}>
          <div className="workflow-scope">
            <h2>{ru ? "Статусы схемы" : "Scheme statuses"}</h2>
            <p className="workflow-help">
              {initial.inherited
                ? ru
                  ? "Вы меняете общую схему во всех пространствах, которые её используют."
                  : "Changes affect every space that inherits the default scheme."
                : scoped
                  ? ru
                    ? "Эти три назначения действуют только в выбранном пространстве."
                    : "These status rules apply only to this space."
                  : ru
                    ? "Изменения затронут пространства с общей схемой."
                    : "Applies to spaces that use the default scheme."}
            </p>
          </div>
          <div className="workflow-grid">
            {WORKFLOW_STATUS_ROLES.map((role) => (
              <Select
                key={role}
                label={
                  ru
                    ? { review: "Проверка", queue: "Очередь", rework: "Доработка" }[role]
                    : { review: "Review", queue: "Queue", rework: "Rework" }[role]
                }
                value={draft.statuses[role] ?? ""}
                onChange={(e) =>
                  setDraft({ ...draft, statuses: { ...draft.statuses, [role]: e.target.value || null } })
                }
              >
                <option value="">{ru ? "Не назначено" : "Unassigned"}</option>
                {statuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            ))}
          </div>
          <div className="workflow-scope">
            <h2>{ru ? "Настройки типа" : "Type settings"}</h2>
            <p className="workflow-help">
              {ru
                ? "Действуют во всех пространствах. Обязательные условия перехода сохраняются."
                : "These settings apply across spaces. Required transition conditions still apply."}
            </p>
          </div>
          <div className="workflow-rules">
            <OwnerRules type={draft.type} patch={patch} />
            <RuleSection
              label={ru ? "Типы и связи" : "Types and links"}
              summary={
                [draft.type.bugTypeId, draft.type.goalTypeId]
                  .map((id) => initial.options.types.find((t) => t.id === id)?.name)
                  .filter(Boolean)
                  .join(", ") || unassigned
              }
            >
              <div className="workflow-grid">
                {(["bugTypeId", "goalTypeId"] as const).map((key) => (
                  <Select
                    key={key}
                    label={key === "bugTypeId" ? (ru ? "Тип багов" : "Bug type") : ru ? "Тип цели" : "Goal type"}
                    value={draft.type[key] ?? ""}
                    onChange={(e) => patch({ [key]: e.target.value || null })}
                  >
                    <option value="">—</option>
                    {initial.options.types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                ))}
                <Select
                  label={ru ? "Связь с багом" : "Bug link"}
                  value={draft.type.causeLinkTypeId ?? ""}
                  onChange={(e) => patch({ causeLinkTypeId: e.target.value || null })}
                >
                  <option value="">—</option>
                  {initial.options.links.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </div>
            </RuleSection>
            <RuleSection label={ru ? "Проверка работы" : "Review"} summary={nameOf(draft.type.review?.fieldId)}>
              <div className="workflow-grid">
                {field(
                  ru ? "Поле проверки" : "Review requirement field",
                  draft.type.review?.fieldId ?? null,
                  (id) => patch({ review: id ? { fieldId: id, requiredOptionId: "", skippedOptionId: "" } : null }),
                  "list",
                )}
                {draft.type.review ? (
                  <>
                    {option(
                      ru ? "Проверка требуется" : "Review required",
                      draft.type.review.fieldId,
                      draft.type.review.requiredOptionId,
                      (id) => patch({ review: { ...draft.type.review!, requiredOptionId: id } }),
                    )}
                    {option(
                      ru ? "Проверка не требуется" : "Review skipped",
                      draft.type.review.fieldId,
                      draft.type.review.skippedOptionId,
                      (id) => patch({ review: { ...draft.type.review!, skippedOptionId: id } }),
                    )}
                  </>
                ) : null}
              </div>
            </RuleSection>
            <RuleSection
              label={ru ? "Решение и критичность бага" : "Bug decision and severity"}
              summary={
                [draft.type.decision?.fieldId, draft.type.severity?.fieldId]
                  .filter(Boolean)
                  .map((id) => nameOf(id))
                  .join(", ") || unassigned
              }
            >
              <div className="workflow-grid workflow-grid-pair">
                {field(
                  ru ? "Поле решения по багу" : "Bug decision field",
                  draft.type.decision?.fieldId ?? null,
                  (id) =>
                    patch({
                      decision: id
                        ? { fieldId: id, options: { before_acceptance: "", later: "", wont_fix: "" } }
                        : null,
                    }),
                  "list",
                )}
                {draft.type.decision
                  ? (["before_acceptance", "later", "wont_fix"] as const).map((role) =>
                      option(
                        labelsForDecision[role],
                        draft.type.decision!.fieldId,
                        draft.type.decision!.options[role],
                        (id) =>
                          patch({
                            decision: {
                              ...draft.type.decision!,
                              options: { ...draft.type.decision!.options, [role]: id },
                            },
                          }),
                      ),
                    )
                  : null}
                {field(
                  ru ? "Поле критичности" : "Severity field",
                  draft.type.severity?.fieldId ?? null,
                  (id) => patch({ severity: id ? { fieldId: id, blockingOptionIds: [] } : null }),
                  "list",
                )}
                {draft.type.severity ? (
                  <fieldset className="workflow-severity">
                    <legend>{ru ? "Блокирующие варианты критичности" : "Blocking severity options"}</legend>
                    {initial.options.fields
                      .find((f) => f.id === draft.type.severity!.fieldId)
                      ?.options.map((o) => (
                        <label className="checkbox-inline" key={o.id}>
                          <input
                            type="checkbox"
                            checked={draft.type.severity!.blockingOptionIds.includes(o.id)}
                            onChange={(e) =>
                              patch({
                                severity: {
                                  ...draft.type.severity!,
                                  blockingOptionIds: e.target.checked
                                    ? [...draft.type.severity!.blockingOptionIds, o.id]
                                    : draft.type.severity!.blockingOptionIds.filter((id) => id !== o.id),
                                },
                              })
                            }
                          />
                          {o.label}
                        </label>
                      ))}
                  </fieldset>
                ) : null}
              </div>
            </RuleSection>
            <RuleSection
              label={ru ? "Команды и колодцы" : "Teams and guilds"}
              summary={
                [draft.type.teamFieldId, draft.type.streamsFieldId]
                  .filter(Boolean)
                  .map((id) => nameOf(id))
                  .join(", ") || unassigned
              }
            >
              <div className="workflow-grid workflow-grid-pair">
                {field(
                  ru ? "Поле фичекоманды" : "Feature team field",
                  draft.type.teamFieldId,
                  (id) => patch({ teamFieldId: id }),
                  "dimension",
                  "feature_teams",
                )}
                {field(
                  ru ? "Поле колодца" : "Guild field",
                  draft.type.streamsFieldId,
                  (id) => patch({ streamsFieldId: id }),
                  "dimension",
                  "guilds",
                )}
              </div>
            </RuleSection>
            <ReportSections type={draft.type} fields={initial.options.fields} patch={patch} />
          </div>
          {problems.length > 0 ? (
            <ul className="workflow-problems" role="alert">
              {Array.from(new Set(problems.map((p) => issue(p.field)))).map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : null}
          {save.isError && !errors?.length ? (
            <Notice
              error={
                save.error instanceof ApiError && save.error.status === 409
                  ? ru
                    ? "Правила уже изменились. Обновите страницу перед сохранением."
                    : "Rules have changed. Reload the page before saving."
                  : errorText(save.error)
              }
              onDismiss={() => save.reset()}
            />
          ) : null}
          <div className="workflow-actions">
            <Button type="submit" disabled={!dirty} loading={save.isPending}>
              {ru ? "Сохранить" : "Save"}
            </Button>
            {dirty ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setDraft(baseline);
                  save.reset();
                }}
              >
                {ru ? "Отменить" : "Discard"}
              </Button>
            ) : null}
            {save.isSuccess && !dirty ? <span role="status">{ru ? "Сохранено" : "Saved"}</span> : null}
          </div>
        </fieldset>
      </form>
    </Card>
  );
}
