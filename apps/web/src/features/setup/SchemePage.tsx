import { ArrowDown, ArrowUp, Trash } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import "./scheme-page.css";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  CANCELLED_OUTCOME,
  isCancellableField,
  canTransition,
  RESPONSIBLE_ROLES,
  STATUS_CATEGORIES,
  type EntryRequirement,
  type StatusCategory,
  type StatusScheme,
  type TicketField,
  type TicketType,
  type WorkflowStatusInput,
} from "@yourtask/contracts";
import { useFields, useResetScheme, useSaveScheme, useScheme, useSpaces, useTicketType } from "../../api/hooks";
import { Badge, Button, Card, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, ReadOnlyNote, useErrorText, useCanAdministerTask } from "../directory/shared";
import { TypeMark } from "./shared";

type Draft = Omit<WorkflowStatusInput, "category"> & { draftId: string; category: StatusCategory | "" };

function missingStatusField(status: Draft): "name" | "category" | "outcomes" | undefined {
  if (!status.name.trim()) return "name";
  if (!status.category) return "category";
  if (status.category === "done" && !status.outcomes.length) return "outcomes";
  return undefined;
}

const requirementId = (requirement: EntryRequirement) =>
  requirement.kind === "field"
    ? `field:${requirement.fieldKey}`
    : requirement.kind === "people"
      ? `people:${requirement.role}`
      : requirement.kind === "comment"
        ? ["comment", requirement.role, requirement.outcome].filter(Boolean).join(":")
        : requirement.kind;

function fromId(id: string): EntryRequirement {
  const [kind, value, outcome] = id.split(":");
  if (kind === "field") return { kind: "field", fieldKey: value ?? "" };
  if (kind === "people") return { kind: "people", role: value as "assignees" | "customer" | "tester" };
  if (kind === "comment")
    return { kind: "comment", role: value as "assignees" | "tester", ...(outcome ? { outcome } : {}) };
  return {
    kind: kind as
      | "description"
      | "checklist_done"
      | "checklist_present"
      | "goal_or_milestone"
      | "tester_if_required"
      | "no_blocking_bugs"
      | "bug_report",
  };
}

/** Схема статусов типа (R-2.10, R-5.1; YT-05). `?space=<id>` — своя схема пространства. */
export function SchemePage() {
  const { t } = useI18n();
  const { id = "" } = useParams();
  const type = useTicketType(id);
  const [params, setParams] = useSearchParams();
  const spaceId = params.get("space") || null;
  const scheme = useScheme(id, spaceId);
  const spaces = useSpaces();
  return (
    <section className="page">
      <div className="scheme-page-heading">
        <PageHeader back={`/types/${id}`} title={t("scheme.title", { type: type.data?.name ?? "" })} />
        {type.data ? <TypeMark color={type.data.color} icon={type.data.icon} iconColor={type.data.iconColor} /> : null}
      </div>
      <ReadOnlyNote />
      <div className="scheme-toolbar">
        <Select
          label={t("scheme.space")}
          onChange={(e) => setParams(e.target.value ? { space: e.target.value } : {})}
          value={spaceId ?? ""}
        >
          <option value="">{t("scheme.default")}</option>
          {(spaces.data?.items ?? []).map((space) => (
            <option key={space.id} value={space.id}>
              {space.name}
            </option>
          ))}
        </Select>
      </div>
      {scheme.isPending || type.isPending ? <Loading /> : null}
      {scheme.isError ? <ErrorState error={scheme.error} /> : null}
      {scheme.data && type.data ? (
        <SchemeEditor
          key={`${scheme.data.spaceId}-${scheme.data.inherited}`}
          canConfigureSpace={Boolean(
            spaces.data?.items.find((space) => space.id === spaceId)?.rights.includes("configure"),
          )}
          scheme={scheme.data}
          type={type.data}
        />
      ) : null}
    </section>
  );
}

function toDrafts(scheme: StatusScheme): Draft[] {
  return scheme.statuses.map((status) => ({ ...status, draftId: status.id }));
}

function SchemeEditor({
  canConfigureSpace,
  scheme,
  type,
}: {
  canConfigureSpace: boolean;
  scheme: StatusScheme;
  type: TicketType;
}) {
  const { t, locale } = useI18n();
  const useAdminBindings = useCanAdministerTask();
  const copy =
    locale === "ru"
      ? {
          sequence: "Последовательность статусов",
          details: "Настройки статуса",
          select: "Выберите статус, чтобы посмотреть условия перехода.",
          empty: "Нет обязательных условий",
          noRoles: "Ответственные не заданы",
          noStatuses: "Добавьте первый статус схемы.",
          strict: "Строгий порядок",
          flexible: "Свободный порядок",
          unlimited: "Без WIP-лимита",
          invalid: "Требует заполнения",
          nameRequired: "Введите название статуса",
          back: "К списку статусов",
          edit: "Изменить",
          hide: "Скрыть условия",
          required: "Для перехода нужны:",
          transitions: "Разрешённые переходы:",
          noTransitions: "Нет других статусов",
          unnamed: "Без названия",
        }
      : {
          sequence: "Status sequence",
          details: "Status settings",
          select: "Select a status to see its transition requirements.",
          empty: "No entry requirements",
          noRoles: "No responsible roles",
          noStatuses: "Add the first status to your scheme.",
          strict: "Strict order",
          flexible: "Flexible order",
          unlimited: "No WIP limit",
          invalid: "Needs attention",
          nameRequired: "Enter a status name",
          back: "Back to statuses",
          edit: "Edit",
          hide: "Hide requirements",
          required: "Required to enter:",
          transitions: "Allowed transitions:",
          noTransitions: "No other statuses",
          unnamed: "Unnamed status",
        };
  const isSuperadmin = useCanAdministerTask();
  const fields = useFields();
  const save = useSaveScheme();
  const reset = useResetScheme();
  const errorText = useErrorText();
  const [strictOrder, setStrictOrder] = useState(scheme.strictOrder);
  const [wipLimit, setWipLimit] = useState(scheme.wipLimit?.toString() ?? "");
  const [statuses, setStatuses] = useState(() => toDrafts(scheme));
  const [selectedId, setSelectedId] = useState(scheme.statuses[0]?.id ?? "");
  const [mobileDetails, setMobileDetails] = useState(false);
  const [requirementsOpen, setRequirementsOpen] = useState<string | null>(null);
  const sequenceRef = useRef<HTMLOListElement>(null);
  const detailRef = useRef<HTMLOListElement>(null);
  const selectStatus = (draftId: string) => {
    flushSync(() => {
      setSelectedId(draftId);
      setMobileDetails(true);
      setRequirementsOpen(null);
    });
    if (window.matchMedia?.("(max-width: 700px)").matches) detailRef.current?.focus();
  };
  const [saved, setSaved] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const dirty = useRef(false);
  const applyScheme = (next: StatusScheme) => {
    setStrictOrder(next.strictOrder);
    setWipLimit(next.wipLimit?.toString() ?? "");
    setStatuses(toDrafts(next));
    setSelectedId((current) =>
      next.statuses.some((status) => status.id === current) ? current : (next.statuses[0]?.id ?? ""),
    );
  };
  const markDirty = () => {
    dirty.current = true;
    setSaved(false);
  };
  useEffect(() => {
    // Background refetches must not replace an unsaved draft or an in-flight save.
    if (dirty.current || save.isPending || reset.isPending) return;
    applyScheme(scheme);
  }, [scheme]);

  const typeFields = useMemo(
    () =>
      type.fieldIds
        .map((fieldId) => fields.data?.items.find((field) => field.id === fieldId))
        .filter((field): field is TicketField => Boolean(field)),
    [fields.data, type.fieldIds],
  );
  const requirementOptions = [
    ...typeFields.map((field) => ({ id: `field:${field.key}`, label: field.name })),
    ...(["assignees", "customer", "tester"] as const).map((role) => ({
      id: `people:${role}`,
      label: t(`scheme.req.people.${role}`),
    })),
    ...(
      [
        "description",
        "checklist_present",
        "checklist_done",
        "goal_or_milestone",
        "no_blocking_bugs",
        "bug_report",
      ] as const
    ).map((id) => ({ id, label: t(`scheme.req.${id}`) })),
    ...(typeFields.some(({ id }) => id === type.reviewFieldId) ||
    scheme.statuses.some((status) =>
      status.requirements.some((requirement) => requirement.kind === "tester_if_required"),
    )
      ? [{ id: "tester_if_required", label: t("scheme.req.tester_if_required") }]
      : []),
    { id: "comment:assignees", label: t("scheme.req.commentAssignees") },
    { id: "comment:tester", label: t("scheme.req.commentTester") },
  ];
  const canConfigure = isSuperadmin || canConfigureSpace;
  const editable = canConfigure && !scheme.inherited;
  const patch = (index: number, change: Partial<Draft>) =>
    setStatuses(statuses.map((status, position) => (position === index ? { ...status, ...change } : status)));
  const move = (index: number, delta: number) => {
    markDirty();
    const next = [...statuses];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item as Draft);
    setStatuses(next);
  };

  function body() {
    return {
      spaceId: scheme.spaceId,
      strictOrder,
      wipLimit: wipLimit === "" ? null : Number(wipLimit),
      statuses: statuses.map(({ draftId, ...status }) => ({
        ...status,
        category: (status.category || undefined) as StatusCategory,
        outcomes: status.category === "done" ? status.outcomes : [],
        requirements: status.requirements.map((item) => {
          if (!isCancellableField(item) || (status.category === "done" && status.outcomes.includes(CANCELLED_OUTCOME)))
            return item;
          const { allowEmptyOnCancel: _, ...plain } = item;
          return plain;
        }),
        ...(scheme.inherited ? { id: undefined } : {}),
      })),
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || save.isPending) return;
    setSaved(false);
    const invalidIndex = statuses.findIndex(missingStatusField);
    const invalid = statuses[invalidIndex];
    if (invalid) {
      save.reset();
      flushSync(() => {
        setValidationAttempted(true);
        setSelectedId(invalid.draftId);
        setMobileDetails(true);
      });
      event.currentTarget
        .querySelector<HTMLElement>(
          `[data-scheme-status="${invalidIndex}"] [data-scheme-field="${missingStatusField(invalid)}"]`,
        )
        ?.focus();
      return;
    }
    save.mutate(
      { typeId: type.id, body: body() },
      {
        onSuccess: (next) => {
          applyScheme(next);
          dirty.current = false;
          setValidationAttempted(false);
          setSaved(true);
        },
      },
    );
  }

  const notice = (
    <Notice
      error={save.isError ? errorText(save.error) : reset.isError ? errorText(reset.error) : null}
      message={saved ? t("common.saved") : null}
      onDismiss={() => {
        save.reset();
        reset.reset();
        setSaved(false);
      }}
    />
  );
  return (
    <Card className="scheme-editor scheme-compact">
      {useAdminBindings ? (
        <Link
          to={`/types/${type.id}/workflow-bindings${scheme.spaceId ? `?space=${encodeURIComponent(scheme.spaceId)}` : ""}`}
          onClick={(event) => {
            if (
              dirty.current &&
              !window.confirm(
                locale === "ru"
                  ? "Несохранённые изменения схемы будут потеряны. Продолжить?"
                  : "Unsaved scheme changes will be lost. Continue?",
              )
            )
              event.preventDefault();
          }}
        >
          {locale === "ru" ? "Правила типа" : "Workflow rules"}
        </Link>
      ) : null}
      {scheme.inherited ? (
        <div className="converter__inherited">
          <p>{t("scheme.inherited")}</p>
          {canConfigure ? (
            <Button
              loading={save.isPending}
              onClick={() => save.mutate({ typeId: type.id, body: body() })}
              variant="secondary"
            >
              {t("scheme.makeOwn")}
            </Button>
          ) : null}
          {notice}
        </div>
      ) : null}
      <form onSubmit={submit} onChangeCapture={markDirty}>
        <fieldset
          className="scheme-editor__fields form-stack"
          disabled={save.isPending || reset.isPending}
          aria-busy={save.isPending || reset.isPending}
        >
          {editable ? (
            <div className="scheme-settings">
              <label className="checkbox-inline">
                <input checked={strictOrder} onChange={(e) => setStrictOrder(e.target.checked)} type="checkbox" />
                {t("scheme.strictOrder")}
              </label>
              <p className="ui-field__hint">{t("scheme.strictOrderHint")}</p>
              <Input
                label={t("scheme.wipLimit")}
                hint={t("scheme.wipLimitHint")}
                type="number"
                min={1}
                max={1000}
                step={1}
                value={wipLimit}
                onChange={(event) => setWipLimit(event.target.value)}
              />
            </div>
          ) : (
            <div className="scheme-overview">
              <Badge>{strictOrder ? copy.strict : copy.flexible}</Badge>
              <Badge>{wipLimit ? `${t("scheme.wipLimit")}: ${wipLimit}` : copy.unlimited}</Badge>
            </div>
          )}
          <div className={`scheme-workspace${mobileDetails ? " scheme-workspace--details" : ""}`}>
            <div className="scheme-sidebar">
              <div className="scheme-sequence-heading">
                <h2>{copy.sequence}</h2>
                <span>{statuses.length}</span>
              </div>
              <p className="ui-field__hint">{copy.select}</p>
              <ol className="scheme-sequence" aria-label={copy.sequence} ref={sequenceRef}>
                {statuses.map((status, index) => (
                  <li key={status.draftId}>
                    <button
                      type="button"
                      className={`scheme-step scheme-step--${status.category || "none"}`}
                      aria-pressed={status.draftId === selectedId}
                      aria-controls="scheme-selected-status"
                      onClick={() => selectStatus(status.draftId)}
                    >
                      <span className="scheme-step__number">{index + 1}</span>
                      <span className="scheme-step__text">
                        <strong>{status.name || copy.unnamed}</strong>
                        <span>
                          {status.category
                            ? t(`scheme.category.${status.category}` as MessageKey)
                            : t("scheme.category.none")}
                          {status.waiting ? ` · ${t("scheme.badgeWaiting")}` : ""}
                        </span>
                        {validationAttempted && missingStatusField(status) ? (
                          <span className="ui-field__error">{copy.invalid}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              {!statuses.length ? <p className="ui-field__hint">{copy.noStatuses}</p> : null}
            </div>
            <div className="scheme-detail">
              <Button
                className="scheme-mobile-back"
                variant="secondary"
                onClick={() => {
                  flushSync(() => setMobileDetails(false));
                  sequenceRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
                }}
              >
                {copy.back}
              </Button>
              <ol
                className="scheme-list"
                id="scheme-selected-status"
                aria-label={copy.details}
                ref={detailRef}
                tabIndex={-1}
              >
                {statuses.map((status, index) =>
                  status.draftId === selectedId ? (
                    <li
                      className={`scheme-status scheme-status--${status.category || "none"}`}
                      data-scheme-status={index}
                      key={status.draftId}
                    >
                      {editable ? (
                        <>
                          <div className="scheme-status__head">
                            <span className="scheme-status__index">{index + 1}</span>
                            <Input
                              data-scheme-field="name"
                              error={validationAttempted && !status.name.trim() ? copy.nameRequired : undefined}
                              label={t("scheme.name")}
                              maxLength={60}
                              onChange={(e) => patch(index, { name: e.target.value })}
                              aria-required="true"
                              value={status.name}
                            />
                            <Select
                              data-scheme-field="category"
                              error={validationAttempted && !status.category ? t("scheme.categoryRequired") : undefined}
                              label={t("scheme.category")}
                              onChange={(e) => patch(index, { category: e.target.value as StatusCategory })}
                              value={status.category}
                            >
                              <option value="">{t("scheme.category.none")}</option>
                              {STATUS_CATEGORIES.map((category) => (
                                <option key={category} value={category}>
                                  {t(`scheme.category.${category}` as MessageKey)}
                                </option>
                              ))}
                            </Select>
                            <span className="order-list__actions">
                              <button
                                aria-label={t("types.moveUp", { name: status.name })}
                                className="ui-icon-button"
                                disabled={index === 0}
                                onClick={() => move(index, -1)}
                                type="button"
                              >
                                <ArrowUp aria-hidden="true" size={16} />
                              </button>
                              <button
                                aria-label={t("types.moveDown", { name: status.name })}
                                className="ui-icon-button"
                                disabled={index === statuses.length - 1}
                                onClick={() => move(index, 1)}
                                type="button"
                              >
                                <ArrowDown aria-hidden="true" size={16} />
                              </button>
                              <button
                                aria-label={t("scheme.remove", { name: status.name })}
                                className="ui-icon-button"
                                onClick={() => {
                                  markDirty();
                                  setStatuses(statuses.filter((_, position) => position !== index));
                                  setSelectedId(statuses[index + 1]?.draftId ?? statuses[index - 1]?.draftId ?? "");
                                }}
                                type="button"
                              >
                                <Trash aria-hidden="true" size={16} />
                              </button>
                            </span>
                          </div>
                          <p className="scheme-transitions">
                            <strong>{copy.transitions}</strong>{" "}
                            {statuses
                              .filter((target) =>
                                canTransition(
                                  {
                                    strictOrder,
                                    statuses: statuses.map((item) => ({
                                      ...item,
                                      id: item.draftId,
                                      category: item.category || "queue",
                                    })),
                                  },
                                  status.draftId,
                                  target.draftId,
                                ),
                              )
                              .map((target) => target.name || copy.unnamed)
                              .join(" · ") || copy.noTransitions}
                          </p>
                          <div className="scheme-status__body">
                            <label className="checkbox-inline">
                              <input
                                checked={status.waiting}
                                onChange={(e) => patch(index, { waiting: e.target.checked })}
                                type="checkbox"
                              />
                              {t("scheme.waiting")}
                            </label>
                            {status.category === "in_progress" && !status.waiting && (
                              <label className="checkbox-inline">
                                <input
                                  type="checkbox"
                                  checked={status.countsPersonLimit ?? true}
                                  onChange={(e) => patch(index, { countsPersonLimit: e.target.checked })}
                                />
                                {t("scheme.personalLimit")}
                              </label>
                            )}
                            <label>
                              {t("scheme.personalLoad")}
                              <select
                                value={status.countsLoad == null ? "auto" : String(status.countsLoad)}
                                onChange={(e) =>
                                  patch(index, {
                                    countsLoad: e.target.value === "auto" ? null : e.target.value === "true",
                                  })
                                }
                              >
                                <option value="auto">{t("scheme.loadAuto")}</option>
                                <option value="true">{t("scheme.loadYes")}</option>
                                <option value="false">{t("scheme.loadNo")}</option>
                              </select>
                            </label>
                            <label className="checkbox-inline">
                              <input
                                checked={status.freezeRequirements}
                                onChange={(e) => patch(index, { freezeRequirements: e.target.checked })}
                                type="checkbox"
                              />
                              {t("scheme.freeze")}
                            </label>
                            {status.category === "done" ? (
                              <fieldset
                                aria-describedby={
                                  validationAttempted && !status.outcomes.length
                                    ? `scheme-outcomes-error-${status.draftId}`
                                    : undefined
                                }
                                aria-invalid={validationAttempted && !status.outcomes.length ? true : undefined}
                                aria-label={`${status.name}: ${t("scheme.outcomes")}`}
                                className="chips"
                                data-scheme-field="outcomes"
                                tabIndex={-1}
                              >
                                <legend className="ui-field__label">{t("scheme.outcomes")}</legend>
                                {type.outcomes.map((outcome) => (
                                  <label className="checkbox-inline" key={outcome.key}>
                                    <input
                                      checked={status.outcomes.includes(outcome.key)}
                                      onChange={(e) => {
                                        if (e.target.checked) {
                                          patch(index, { outcomes: [...status.outcomes, outcome.key] });
                                        } else {
                                          patch(index, {
                                            outcomes: status.outcomes.filter((key) => key !== outcome.key),
                                            requirements: status.requirements.filter(
                                              (requirement) =>
                                                requirement.kind !== "comment" || requirement.outcome !== outcome.key,
                                            ),
                                          });
                                        }
                                      }}
                                      type="checkbox"
                                    />
                                    {outcome.label}
                                  </label>
                                ))}
                                {validationAttempted && !status.outcomes.length ? (
                                  <p
                                    className="ui-field__error"
                                    id={`scheme-outcomes-error-${status.draftId}`}
                                    role="alert"
                                  >
                                    {t("scheme.outcomeRequired")}
                                  </p>
                                ) : null}
                              </fieldset>
                            ) : null}
                            <div className="scheme-requirements-summary">
                              <p>
                                {status.requirements.length
                                  ? `${copy.required} ${status.requirements
                                      .map((requirement) => {
                                        const option = requirementOptions.find(
                                          (item) => item.id === requirementId(requirement),
                                        );
                                        if (option) return option.label;
                                        if (requirement.kind === "field") return requirement.fieldKey;
                                        if (requirement.kind === "comment")
                                          return t("scheme.req.commentForOutcome", {
                                            comment: t(
                                              requirement.role === "tester"
                                                ? "scheme.req.commentTester"
                                                : "scheme.req.commentAssignees",
                                            ),
                                            outcome:
                                              type.outcomes.find((item) => item.key === requirement.outcome)?.label ??
                                              requirement.outcome ??
                                              "",
                                          });
                                        return requirement.kind;
                                      })
                                      .join(", ")}`
                                  : copy.empty}
                              </p>
                              <Button
                                variant="secondary"
                                aria-expanded={requirementsOpen === status.draftId}
                                aria-controls={`scheme-requirements-${status.draftId}`}
                                onClick={() =>
                                  setRequirementsOpen(requirementsOpen === status.draftId ? null : status.draftId)
                                }
                              >
                                {requirementsOpen === status.draftId ? copy.hide : copy.edit}
                              </Button>
                            </div>
                            <div
                              className="scheme-conditions"
                              id={`scheme-requirements-${status.draftId}`}
                              hidden={requirementsOpen !== status.draftId}
                            >
                              <fieldset className="chips" aria-label={`${status.name}: ${t("scheme.requirements")}`}>
                                <legend className="ui-field__label">{t("scheme.requirements")}</legend>
                                {[
                                  ...requirementOptions,
                                  ...type.outcomes
                                    .filter(
                                      (outcome) => status.outcomes.includes(outcome.key) && outcome.key !== "cancelled",
                                    )
                                    .flatMap((outcome) =>
                                      (["assignees", "tester"] as const).map((role) => ({
                                        id: `comment:${role}:${outcome.key}`,
                                        label: t("scheme.req.commentForOutcome", {
                                          comment: t(
                                            role === "assignees"
                                              ? "scheme.req.commentAssignees"
                                              : "scheme.req.commentTester",
                                          ),
                                          outcome: outcome.label,
                                        }),
                                      })),
                                    ),
                                ].map((option) => {
                                  const ids = status.requirements.map(requirementId);
                                  return (
                                    <label className="checkbox-inline" key={option.id}>
                                      <input
                                        checked={ids.includes(option.id)}
                                        onChange={(e) =>
                                          patch(index, {
                                            requirements: e.target.checked
                                              ? [...status.requirements, fromId(option.id)]
                                              : status.requirements.filter((item) => requirementId(item) !== option.id),
                                          })
                                        }
                                        type="checkbox"
                                      />
                                      {option.label}
                                    </label>
                                  );
                                })}
                              </fieldset>
                              {status.category === "done" &&
                                status.outcomes.includes(CANCELLED_OUTCOME) &&
                                status.requirements.some(isCancellableField) && (
                                  <fieldset className="chips">
                                    <legend className="ui-field__label">{t("scheme.optionalOnCancel")}</legend>
                                    {status.requirements.filter(isCancellableField).map((field) => {
                                      const id = requirementId(field);
                                      return (
                                        <label key={id} className="checkbox-inline">
                                          <input
                                            type="checkbox"
                                            checked={field.allowEmptyOnCancel ?? false}
                                            onChange={(event) => {
                                              const checked = event.target.checked;
                                              patch(index, {
                                                requirements: status.requirements.map((item) =>
                                                  item !== field
                                                    ? item
                                                    : checked
                                                      ? { ...field, allowEmptyOnCancel: true }
                                                      : fromId(id),
                                                ),
                                              });
                                            }}
                                          />
                                          {requirementOptions.find((option) => option.id === id)?.label ?? id}
                                        </label>
                                      );
                                    })}
                                  </fieldset>
                                )}
                              <fieldset className="chips" aria-label={`${status.name}: ${t("scheme.roles")}`}>
                                <legend className="ui-field__label">{t("scheme.roles")}</legend>
                                {RESPONSIBLE_ROLES.map((role) => (
                                  <label className="checkbox-inline" key={role}>
                                    <input
                                      checked={status.responsibleRoles.includes(role)}
                                      onChange={(e) =>
                                        patch(index, {
                                          responsibleRoles: e.target.checked
                                            ? [...status.responsibleRoles, role]
                                            : status.responsibleRoles.filter((item) => item !== role),
                                        })
                                      }
                                      type="checkbox"
                                    />
                                    {t(`scheme.role.${role}`)}
                                  </label>
                                ))}
                              </fieldset>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="scheme-readonly">
                          <div className="scheme-readonly__heading">
                            <span className="scheme-step__number">{index + 1}</span>
                            <h3>{status.name}</h3>
                          </div>
                          {status.freezeRequirements ? <Badge>{t("scheme.freeze")}</Badge> : null}
                          <section>
                            <h4>{t("scheme.requirements")}</h4>
                            {status.requirements.length ? (
                              <ul>
                                {status.requirements.map((requirement) => {
                                  const option = requirementOptions.find(
                                    (item) => item.id === requirementId(requirement),
                                  );
                                  const label =
                                    option?.label ??
                                    (requirement.kind === "field"
                                      ? requirement.fieldKey
                                      : requirement.kind === "comment"
                                        ? t("scheme.req.commentForOutcome", {
                                            comment: t(
                                              requirement.role === "tester"
                                                ? "scheme.req.commentTester"
                                                : "scheme.req.commentAssignees",
                                            ),
                                            outcome:
                                              type.outcomes.find((item) => item.key === requirement.outcome)?.label ??
                                              requirement.outcome ??
                                              "",
                                          })
                                        : requirement.kind);
                                  return <li key={requirementId(requirement)}>{label}</li>;
                                })}
                              </ul>
                            ) : (
                              <p>{copy.empty}</p>
                            )}
                          </section>
                          {status.category === "done" && status.outcomes.length ? (
                            <section>
                              <h4>{t("scheme.outcomes")}</h4>
                              <div className="scheme-readonly__badges">
                                {status.outcomes.map((key) => (
                                  <Badge key={key}>
                                    {type.outcomes.find((outcome) => outcome.key === key)?.label ?? key}
                                  </Badge>
                                ))}
                              </div>
                            </section>
                          ) : null}
                          <section>
                            <h4>{t("scheme.roles")}</h4>
                            <p>
                              {status.responsibleRoles.length
                                ? status.responsibleRoles.map((role) => t(`scheme.role.${role}`)).join(", ")
                                : copy.noRoles}
                            </p>
                          </section>
                        </div>
                      )}
                      {editable ? (
                        <p className="scheme-status__summary">
                          {status.category ? (
                            <Badge>{t(`scheme.category.${status.category}` as MessageKey)}</Badge>
                          ) : null}
                          {status.waiting ? <Badge variant="warning">{t("scheme.badgeWaiting")}</Badge> : null}
                        </p>
                      ) : null}
                    </li>
                  ) : null,
                )}
              </ol>
            </div>
          </div>
          {editable ? (
            <Button
              onClick={() => {
                markDirty();
                const draftId = crypto.randomUUID();
                selectStatus(draftId);
                setStatuses([
                  ...statuses,
                  {
                    draftId,
                    name: t("scheme.newStatus"),
                    category: "",
                    waiting: false,
                    outcomes: [],
                    requirements: [],
                    responsibleRoles: [],
                    freezeRequirements: false,
                  },
                ]);
              }}
              variant="secondary"
            >
              {t("scheme.addStatus")}
            </Button>
          ) : null}
          {editable ? (
            <div className="page-actions">
              <Button loading={save.isPending} type="submit">
                {t("common.save")}
              </Button>
              {scheme.spaceId && !scheme.inherited ? (
                <Button
                  loading={reset.isPending}
                  onClick={() => reset.mutate({ typeId: type.id, spaceId: scheme.spaceId as string })}
                  variant="secondary"
                >
                  {t("scheme.resetOwn")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {editable ? notice : null}
        </fieldset>
      </form>
    </Card>
  );
}
