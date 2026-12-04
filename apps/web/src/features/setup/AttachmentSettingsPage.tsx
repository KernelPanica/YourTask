import { Plus, Trash } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import {
  FILE_KIND_KEYS,
  FILE_KINDS,
  MAX_CUSTOM_ATTACHMENT_TYPES,
  MAX_CUSTOM_ATTACHMENT_TYPE_NAME_LENGTH,
  normalizeCustomAttachmentExtension,
  type AttachmentSettings,
  type CustomAttachmentType,
  type FileKind,
} from "@yourtask/contracts";
import { useAttachmentSettings, useUpdateAttachmentSettings } from "../../api/hooks";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { Button, Card, Input } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, ReadOnlyNote, useErrorText, useIsSuperadmin } from "../directory/shared";

import "./attachment-settings.css";

const MB = 1024 * 1024;

/** Лимиты вложений (R-2.24; YT-13): на файл, на тикет, на пространство и допустимые типы. Действуют сразу. */
export function AttachmentSettingsPage() {
  const { t } = useI18n();
  const settings = useAttachmentSettings();
  return (
    <section className="page">
      <PageHeader description={t("attachments.settingsLead")} title={t("attachments.settingsTitle")} />
      <ReadOnlyNote />
      {settings.isPending ? <Loading /> : null}
      {settings.isError ? <ErrorState error={settings.error} /> : null}
      {settings.data ? <SettingsForm settings={settings.data} /> : null}
    </section>
  );
}

function SettingsForm({ settings }: { settings: AttachmentSettings }) {
  const { t } = useI18n();
  const isSuperadmin = useIsSuperadmin();
  const save = useUpdateAttachmentSettings();
  const errorText = useErrorText();
  const toMb = (bytes: number) => String(Math.round((bytes / MB) * 100) / 100);
  const [file, setFile] = useState(toMb(settings.maxFileBytes));
  const [ticket, setTicket] = useState(toMb(settings.maxTicketBytes));
  const [space, setSpace] = useState(toMb(settings.maxSpaceBytes));
  const [allowed, setAllowed] = useState<string[]>(settings.allowed);
  const [customTypes, setCustomTypes] = useState(settings.customTypes ?? []);
  const [addingType, setAddingType] = useState(false);
  const addTypeId = useId();
  const addTypeTrigger = useRef<HTMLButtonElement>(null);

  function closeAddType() {
    setAddingType(false);
    addTypeTrigger.current?.focus();
  }
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [file, ticket, space, allowed, customTypes]);
  return (
    <Card>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isSuperadmin || save.isPending) return;
          save.mutate(
            {
              maxFileBytes: Math.round(Number(file) * MB),
              maxTicketBytes: Math.round(Number(ticket) * MB),
              maxSpaceBytes: Math.round(Number(space) * MB),
              allowed: allowed as FileKind[],
              customTypes,
            },
            { onSuccess: () => setSaved(true) },
          );
        }}
      >
        <Notice
          error={save.isError ? errorText(save.error) : null}
          message={saved ? t("common.saved") : null}
          onDismiss={() => {
            save.reset();
            setSaved(false);
          }}
        />
        <fieldset className="plain-fieldset form-stack" disabled={!isSuperadmin || save.isPending}>
          <div className="form-row">
            <Input
              label={t("attachments.maxFile")}
              min={0.01}
              onChange={(e) => setFile(e.target.value)}
              step="any"
              type="number"
              value={file}
            />
            <Input
              label={t("attachments.maxTicket")}
              min={0.01}
              onChange={(e) => setTicket(e.target.value)}
              step="any"
              type="number"
              value={ticket}
            />
            <Input
              label={t("attachments.maxSpace")}
              min={0.01}
              onChange={(e) => setSpace(e.target.value)}
              step="any"
              type="number"
              value={space}
            />
          </div>
          <CheckboxPicker
            label={t("attachments.allowed")}
            onChange={setAllowed}
            options={FILE_KIND_KEYS.map((kind) => ({
              id: kind,
              label: `${FILE_KINDS[kind].extensions.map((extension) => `.${extension}`).join(", ")}`,
              hint: t(`attachments.group.${FILE_KINDS[kind].group}` as MessageKey),
            }))}
            value={allowed}
          />
          <section aria-labelledby="custom-attachment-types" className="attachment-custom-types">
            <div className="attachment-custom-types__header">
              <h2 id="custom-attachment-types">{t("attachments.customTypes")}</h2>
              {isSuperadmin ? (
                <button
                  aria-controls={addTypeId}
                  aria-expanded={addingType}
                  className="ui-button ui-button--secondary"
                  disabled={!addingType && customTypes.length >= MAX_CUSTOM_ATTACHMENT_TYPES}
                  onClick={() => setAddingType((current) => !current)}
                  ref={addTypeTrigger}
                  type="button"
                >
                  <span>
                    <Plus aria-hidden="true" size={16} />
                    {t("attachments.customAdd")}
                  </span>
                </button>
              ) : null}
            </div>
            {isSuperadmin ? (
              <div hidden={!addingType} id={addTypeId}>
                {addingType ? (
                  <CustomTypeEditor
                    existing={customTypes}
                    onAdd={(type) => {
                      setCustomTypes((current) => [...current, type]);
                      closeAddType();
                    }}
                    onClose={closeAddType}
                  />
                ) : null}
              </div>
            ) : null}
            <p className="ui-field__hint">{t("attachments.customHint")}</p>
            {customTypes.length ? (
              <ul className="attachment-custom-types__list">
                {customTypes.map((type) => (
                  <li key={type.extension}>
                    <span>
                      <strong>{type.name}</strong> <code>.{type.extension}</code>
                    </span>
                    {isSuperadmin ? (
                      <button
                        aria-label={t("attachments.customRemove", { extension: type.extension })}
                        className="ui-icon-button"
                        onClick={() =>
                          setCustomTypes((current) => current.filter((item) => item.extension !== type.extension))
                        }
                        type="button"
                      >
                        <Trash aria-hidden="true" size={16} />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ui-field__hint">{t("attachments.customEmpty")}</p>
            )}
          </section>
        </fieldset>
        {isSuperadmin ? (
          <div className="page-actions">
            <Button loading={save.isPending} type="submit">
              {t("common.save")}
            </Button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}

function CustomTypeEditor({
  existing,
  onAdd,
  onClose,
}: {
  existing: readonly CustomAttachmentType[];
  onAdd(type: CustomAttachmentType): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [extension, setExtension] = useState("");
  const [error, setError] = useState<string>();

  function add() {
    const normalized = normalizeCustomAttachmentExtension(extension);
    if (!normalized) {
      setError(t("attachments.customInvalid"));
      return;
    }
    if (existing.some((type) => type.extension === normalized)) {
      setError(t("attachments.customDuplicate"));
      return;
    }
    if (!name.trim() || existing.length >= MAX_CUSTOM_ATTACHMENT_TYPES) return;
    onAdd({ extension: normalized, name: name.trim() });
  }

  return (
    <div
      aria-label={t("attachments.customAdd")}
      className="attachment-custom-types__editor"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          event.target instanceof HTMLInputElement
        ) {
          event.preventDefault();
          if (name.trim() && extension.trim()) add();
        }
      }}
      role="group"
    >
      <div className="attachment-custom-types__fields">
        <Input
          aria-required="true"
          autoFocus
          label={t("attachments.customName")}
          maxLength={MAX_CUSTOM_ATTACHMENT_TYPE_NAME_LENGTH}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
        <Input
          aria-required="true"
          error={error}
          hint={t("attachments.customExtensionHint")}
          label={t("attachments.customExtension")}
          onChange={(event) => {
            setExtension(event.target.value);
            setError(undefined);
          }}
          spellCheck={false}
          value={extension}
        />
      </div>
      <div className="attachment-custom-types__actions">
        <Button onClick={onClose} variant="secondary">
          {t("common.cancel")}
        </Button>
        <Button disabled={!name.trim() || !extension.trim()} onClick={add}>
          {t("attachments.customConfirm")}
        </Button>
      </div>
    </div>
  );
}
