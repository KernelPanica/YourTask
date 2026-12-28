import { ConditionalWorkflowSettings } from "./ConditionalWorkflowSettings";
import { TypeRetirementSettings } from "./TypeRetirementSettings";
import { workCategories, type WorkCategory } from "@yourworkspace/client/activity";
import { ArrowDown, ArrowUp, Plus } from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PROGRESS_SOURCES, type ProgressSource, type RollupSettings, type TicketType } from "@yourtask/contracts";
import {
  useMe,
  useCreateTemplate,
  useCreateTicketType,
  useDeleteTicketType,
  useFields,
  useTicketType,
  useTicketTypes,
  useUpdateTicketType,
} from "../../api/hooks";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { Badge, Button, Card, Dialog, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, QuickCreate, ReadOnlyNote, useErrorText, useCanAdministerTask } from "../directory/shared";
import { lines, Textarea, TypeMark } from "./shared";
import { TypeIconEditor } from "./TypeIconEditor";
import "./type-list.css";

function useTypeEditor() {
  const { data } = useMe();
  const admin = useCanAdministerTask();
  return admin || Boolean(data?.canEditTicketTypes);
}
function TypeScopeNote() {
  const { locale } = useI18n();
  return useTypeEditor() ? (
    <p className="ui-field__hint">
      {locale === "ru"
        ? "Изменения типа действуют во всех пространствах."
        : "Changes to this type apply to all spaces."}
    </p>
  ) : (
    <ReadOnlyNote />
  );
}
const NEW_TYPE_COLOR = "#0C5CAB";

/** Типы тикетов (R-2.7, YT-04): список и создание. */
export function TypesPage() {
  const { t } = useI18n();
  const types = useTicketTypes();
  const canCreate = useTypeEditor();
  const [creating, setCreating] = useState(false);
  return (
    <section className="page">
      <PageHeader description={t("types.description")} title={t("types.title")} />
      <TypeScopeNote />
      {canCreate ? (
        <div className="page-actions">
          <Button aria-haspopup="dialog" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" size={18} />
            {t("types.add")}
          </Button>
        </div>
      ) : null}
      {canCreate && creating ? <CreateTypeDialog onClose={() => setCreating(false)} /> : null}
      {types.isPending ? <Loading /> : null}
      {types.isError ? <ErrorState error={types.error} onRetry={() => void types.refetch()} /> : null}
      {types.data ? (
        <ul className="ticket-types-list">
          {types.data.items.map((type) => (
            <li key={type.id}>
              <TypeDisclosure type={type} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function TypeDisclosure({ type }: { type: TicketType }) {
  const { t, locale } = useI18n();
  const [opened, setOpened] = useState(false);
  const canEdit = useTypeEditor();
  return (
    <details
      className="ticket-type-disclosure"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>
        <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} />
        <span className="ticket-type-disclosure__heading">
          <strong>{type.name}</strong>
          <span className="data-table__sub">
            {type.key} · {t("types.templates")}: {type.templates.map((item) => item.name).join(", ") || "—"}
          </span>
        </span>
        {type.system ? <Badge>{t("types.system")}</Badge> : null}
        {canEdit ? (
          <Link
            className="ticket-type-disclosure__edit"
            onClick={(event) => event.stopPropagation()}
            to={`/types/${type.id}`}
          >
            {locale === "ru" ? "Изменить" : "Edit"}
          </Link>
        ) : null}
      </summary>
      {opened ? (
        <div className="ticket-type-disclosure__body">
          <TypeDetails type={type} />
        </div>
      ) : null}
    </details>
  );
}

function CreateTypeDialog({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const create = useCreateTicketType();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const [appearance, setAppearance] = useState<Pick<TicketType, "icon" | "color" | "iconColor">>({
    color: NEW_TYPE_COLOR,
    icon: "flag",
    iconColor: null,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = name.trim();
    if (!title || create.isPending) return;
    create.mutate({ name: title, ...appearance }, { onSuccess: (type) => navigate(`/types/${type.id}`) });
  }

  return (
    <Dialog
      className="type-create-dialog"
      onClose={() => {
        if (!create.isPending) onClose();
      }}
      open
      title={t("types.add")}
    >
      <form className="form-stack" onSubmit={submit}>
        <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
        <fieldset className="form-stack type-form" disabled={create.isPending}>
          <Input
            label={t("common.name")}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
          <TypeIconEditor name={name} {...appearance} onChange={setAppearance} />
        </fieldset>
        <div className="dialog-actions">
          <Button disabled={create.isPending} onClick={onClose} type="button" variant="secondary">
            {t("common.cancel")}
          </Button>
          <Button disabled={!name.trim()} loading={create.isPending} type="submit">
            {t("common.create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function TypePage() {
  const { t } = useI18n();
  const { id = "" } = useParams();
  const type = useTicketType(id);
  return (
    <section className="page">
      <PageHeader back="/types" title={type.data?.name ?? t("types.title")} />
      {type.isPending ? <Loading /> : null}
      {type.isError ? <ErrorState error={type.error} /> : null}
      {type.data ? <TypeDetails key={type.data.id} type={type.data} /> : null}
    </section>
  );
}

function TypeDetails({ type }: { type: TicketType }) {
  return (
    <div className="type-details-layout">
      <TypeForm type={type} />
      <TemplatesCard type={type} />
      <ConditionalWorkflowSettings type={type} />
      <TypeRetirementSettings type={type} />
    </div>
  );
}

function toForm(type: TicketType) {
  return {
    name: type.name,
    color: type.color,
    icon: type.icon,
    iconColor: type.iconColor ?? null,
    ...(!type.system ? { activityCategory: type.activityCategory ?? "task" } : {}),
    fieldIds: type.fieldIds,
    documentFieldIds: type.documentFieldIds ?? [],
    rollups: type.rollups,
    allowedParentTypeIds: type.allowedParentTypeIds,
    outcomes: type.outcomes.map((outcome) => `${outcome.key} — ${outcome.label}`).join("\n"),
  };
}

/** «done — Выполнено» по строке → исходы типа. */
function parseOutcomes(text: string) {
  return lines(text).map((line) => {
    const [key, ...label] = line.split(/\s+[—–-]\s+/);
    return { key: (key ?? "").trim(), label: label.join(" — ").trim() || (key ?? "").trim() };
  });
}

function TypeForm({ type }: { type: TicketType }) {
  const { t, locale } = useI18n();
  const isSuperadmin = useCanAdministerTask();
  const canEdit = useTypeEditor();
  const fields = useFields();
  const types = useTicketTypes();
  const update = useUpdateTicketType();
  const remove = useDeleteTicketType();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const [form, setForm] = useState(() => toForm(type));
  const [saved, setSaved] = useState(false);
  useEffect(() => setForm(toForm(type)), [type]);

  const fieldById = new Map((fields.data?.items ?? []).map((field) => [field.id, field]));
  const setRollup = <K extends keyof RollupSettings>(key: K, value: RollupSettings[K]) =>
    setForm({ ...form, rollups: { ...form.rollups, [key]: value } });
  const move = (index: number, delta: number) => {
    const next = [...form.fieldIds];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item as string);
    setForm({ ...form, fieldIds: next });
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEdit) return;
    update.mutate(
      { id: type.id, body: { ...form, outcomes: parseOutcomes(form.outcomes) } },
      { onSuccess: () => setSaved(true) },
    );
  }

  return (
    <Card>
      <TypeScopeNote />
      <Notice
        error={update.isError ? errorText(update.error) : remove.isError ? errorText(remove.error) : null}
        message={saved ? t("common.saved") : null}
        onDismiss={() => {
          update.reset();
          remove.reset();
          setSaved(false);
        }}
      />
      <form className="form-stack" onSubmit={submit}>
        <fieldset className="form-stack type-form" disabled={!canEdit}>
          <span className="data-table__sub">
            {t("types.key")}: <code>{type.key}</code>
          </span>
          <Input
            label={t("common.name")}
            maxLength={120}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
            value={form.name}
          />
          <TypeIconEditor
            name={form.name}
            color={form.color}
            icon={form.icon}
            iconColor={form.iconColor}
            onChange={(appearance) => setForm((current) => ({ ...current, ...appearance }))}
          />

          {!type.system && (
            <Select
              label={t("types.activityCategory")}
              value={form.activityCategory ?? "task"}
              onChange={(event) => setForm({ ...form, activityCategory: event.target.value as WorkCategory })}
            >
              {workCategories.map((category) => (
                <option key={category} value={category}>
                  {t(`types.activity.${category}` as MessageKey)}
                </option>
              ))}
            </Select>
          )}

          <CheckboxPicker
            label={t("types.fields")}
            onChange={(fieldIds) =>
              // Новые поля — в конец, порядок уже выбранных сохраняем.
              setForm({
                ...form,
                documentFieldIds: form.documentFieldIds.filter((id) => fieldIds.includes(id)),
                fieldIds: [
                  ...form.fieldIds.filter((fieldId) => fieldIds.includes(fieldId)),
                  ...fieldIds.filter((fieldId) => !form.fieldIds.includes(fieldId)),
                ],
              })
            }
            options={(fields.data?.items ?? []).map((field) => ({
              id: field.id,
              label: field.name,
              hint: `${field.key} · ${t(`fields.kind.${field.kind}` as MessageKey)}`,
            }))}
            value={form.fieldIds}
          />
          <div className="ui-field">
            <span className="ui-field__label">{t("types.fieldsHint")}</span>
            {form.fieldIds.length === 0 ? <p className="ui-field__hint">{t("types.noFields")}</p> : null}
            <ol className="order-list">
              {form.fieldIds.map((fieldId, index) => {
                const name = fieldById.get(fieldId)?.name ?? fieldId;
                return (
                  <li key={fieldId}>
                    <span>{name}</span>
                    {fieldById.get(fieldId)?.kind === "text" && !fieldById.get(fieldId)?.system ? (
                      <label className="checkbox-inline">
                        <input
                          type="checkbox"
                          checked={form.documentFieldIds.includes(fieldId)}
                          onChange={(event) =>
                            setForm({
                              ...form,
                              documentFieldIds: event.target.checked
                                ? [...form.documentFieldIds, fieldId]
                                : form.documentFieldIds.filter((id) => id !== fieldId),
                            })
                          }
                        />
                        {locale === "ru" ? "Назначение документа" : "Document purpose"}
                      </label>
                    ) : null}
                    <span className="order-list__actions">
                      <button
                        aria-label={t("types.moveUp", { name })}
                        className="ui-icon-button"
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                        type="button"
                      >
                        <ArrowUp aria-hidden="true" size={16} />
                      </button>
                      <button
                        aria-label={t("types.moveDown", { name })}
                        className="ui-icon-button"
                        disabled={index === form.fieldIds.length - 1}
                        onClick={() => move(index, 1)}
                        type="button"
                      >
                        <ArrowDown aria-hidden="true" size={16} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <fieldset className="form-stack rollups">
            <legend className="ui-field__label">{t("types.rollups")}</legend>
            <p className="ui-field__hint">{t("types.rollupsHint")}</p>
            <label className="checkbox-inline">
              <input
                checked={form.rollups.status}
                onChange={(e) => setRollup("status", e.target.checked)}
                type="checkbox"
              />
              {t("types.rollup.status")}
            </label>
            <Select
              label={t("types.rollup.progress")}
              onChange={(e) => setRollup("progress", e.target.value as ProgressSource)}
              value={form.rollups.progress}
            >
              {PROGRESS_SOURCES.map((source) => (
                <option key={source} value={source}>
                  {t(`types.rollup.progress.${source}` as MessageKey)}
                </option>
              ))}
            </Select>
            <label className="checkbox-inline">
              <input
                checked={form.rollups.progressByEstimate}
                onChange={(e) => setRollup("progressByEstimate", e.target.checked)}
                type="checkbox"
              />
              {t("types.rollup.progressByEstimate")}
            </label>
            <label className="checkbox-inline">
              <input
                checked={form.rollups.dates}
                onChange={(e) => setRollup("dates", e.target.checked)}
                type="checkbox"
              />
              {t("types.rollup.dates")}
            </label>
            <label className="checkbox-inline">
              <input
                checked={form.rollups.estimates}
                onChange={(e) => setRollup("estimates", e.target.checked)}
                type="checkbox"
              />
              {t("types.rollup.estimates")}
            </label>
          </fieldset>

          <Textarea
            hint={t("types.outcomesHint")}
            label={t("types.outcomes")}
            onChange={(e) => setForm({ ...form, outcomes: e.target.value })}
            rows={4}
            value={form.outcomes}
          />
          <CheckboxPicker
            label={t("types.parents")}
            onChange={(allowedParentTypeIds) => setForm({ ...form, allowedParentTypeIds })}
            options={(types.data?.items ?? []).map((item) => ({ id: item.id, label: item.name }))}
            value={form.allowedParentTypeIds}
          />
          <p className="ui-field__hint">{t("types.parentsHint")}</p>
        </fieldset>
        {canEdit ? (
          <div className="page-actions">
            <Button loading={update.isPending} type="submit">
              {t("common.save")}
            </Button>
            {isSuperadmin && !type.system ? (
              <Button
                loading={remove.isPending}
                onClick={() => {
                  if (window.confirm(t("types.deleteConfirm", { name: type.name }))) {
                    remove.mutate(type.id, { onSuccess: () => navigate("/types") });
                  }
                }}
                variant="danger"
              >
                {t("common.delete")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </form>
    </Card>
  );
}

function TemplatesCard({ type }: { type: TicketType }) {
  const { t } = useI18n();
  const create = useCreateTemplate();
  const navigate = useNavigate();
  const errorText = useErrorText();
  return (
    <Card>
      <h2>{t("types.scheme")}</h2>
      <p>
        <Link className="link-action" to={`/types/${type.id}/scheme`}>
          {t("types.schemeOpen")}
        </Link>
      </p>
      <h2>{t("types.templates")}</h2>
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
      {type.templates.length === 0 ? <p className="ui-field__hint">{t("types.templatesEmpty")}</p> : null}
      <ul className="link-list">
        {type.templates.map((template) => (
          <li key={template.id}>
            <Link to={`/templates/${template.id}`}>{template.name}</Link>
          </li>
        ))}
      </ul>
      <QuickCreate
        label={t("types.templateName")}
        onCreate={(name, reset) =>
          create.mutate(
            { typeId: type.id, body: { name } },
            {
              onSuccess: (template) => {
                reset();
                navigate(`/templates/${template.id}`);
              },
            },
          )
        }
        pending={create.isPending}
        submitLabel={t("types.addTemplate")}
      />
    </Card>
  );
}
