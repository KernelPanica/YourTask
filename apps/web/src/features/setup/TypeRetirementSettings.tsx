import "./workflow-settings.css";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TicketType } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useTicketTypes, directoryKeys } from "../../api/hooks";
import { Button, Card, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useCanAdministerTask, useErrorText } from "../directory/shared";
interface Preview {
  typeId: string;
  targetTypeId: string | null;
  creationEnabled: boolean;
  version: number;
  previewToken: string;
  limited: boolean;
  tickets: { total: number; active: number; archived: number; deleted: number };
  fieldsNotInTarget: string[];
  statusMapping: { sourceId: string; name: string; targets: string[] }[];
}
export function TypeRetirementSettings({ type }: { type: TicketType }) {
  const { t, locale } = useI18n();
  const allowed = useCanAdministerTask();
  const types = useTicketTypes();
  const client = useQueryClient();
  const errorText = useErrorText();
  const [target, setTarget] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const path = `/api/v1/ticket-types/${type.id}`;
  const preview = useMutation({
    mutationFn: () => api<Preview>(`${path}/retirement-preview${target ? `?targetTypeId=${target}` : ""}`),
    onSuccess: () => setAcknowledged(false),
  });
  const apply = useMutation({
    mutationFn: () =>
      api<Preview>(`${path}/retirement`, {
        method: "POST",
        body: JSON.stringify({
          version: preview.data!.version,
          previewToken: preview.data!.previewToken,
          targetTypeId: preview.data!.targetTypeId,
          creationDisabled: preview.data!.creationEnabled,
        }),
      }),
    onSuccess: () => {
      preview.reset();
      setAcknowledged(false);
      void client.invalidateQueries({ queryKey: directoryKeys.types });
    },
  });
  if (!allowed) return null;
  return (
    <Card>
      <h2>{locale === "ru" ? "Доступность типа при создании" : "Availability when creating tickets"}</h2>
      <p>
        {locale === "ru"
          ? "Предпросмотр ничего не меняет. Отдельное применение скрывает тип только из создания; существующие задачи, история, поля и связи сохраняются. Вернуть создание можно тем же действием."
          : "Preview changes nothing. Applying this option only hides the type from creation; existing tickets, history, fields and links remain. The option can be reversed here."}
      </p>
      <Select
        label={locale === "ru" ? "Предлагаемый тип для новых задач" : "Suggested type for new tickets"}
        value={target}
        disabled={apply.isPending}
        onChange={(event) => {
          setTarget(event.target.value);
          preview.reset();
          setAcknowledged(false);
        }}
      >
        <option value="">—</option>
        {(types.data?.items ?? [])
          .filter((item) => item.id !== type.id && item.creationEnabled !== false)
          .map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
      </Select>
      <Button
        type="button"
        variant="secondary"
        loading={preview.isPending}
        disabled={apply.isPending}
        onClick={() => preview.mutate()}
      >
        {locale === "ru" ? "Предпросмотр изменений" : "Preview changes"}
      </Button>
      {preview.isError || apply.isError ? (
        <Notice
          error={errorText(apply.error ?? preview.error)}
          onDismiss={() => {
            apply.reset();
            preview.reset();
          }}
        />
      ) : null}
      {preview.data ? (
        <div className="form-stack">
          <p>
            {locale === "ru" ? "Доступные задачи" : "Visible tickets"}: {preview.data.tickets.total} ·{" "}
            {locale === "ru" ? "активные" : "active"}: {preview.data.tickets.active} ·{" "}
            {locale === "ru" ? "архивные" : "archived"}: {preview.data.tickets.archived} ·{" "}
            {locale === "ru" ? "удалённые" : "deleted"}: {preview.data.tickets.deleted}
          </p>
          {preview.data.limited ? (
            <p className="ui-field__hint">
              {locale === "ru"
                ? "Показаны только задачи с полным доступом текущего администратора."
                : "Only tickets fully accessible to the current administrator are included."}
            </p>
          ) : null}
          {target ? (
            <>
              <p>
                {locale === "ru" ? "Полей вне целевого типа" : "Fields outside the target type"}:{" "}
                {preview.data.fieldsNotInTarget.length}
              </p>
              <ul>
                {preview.data.statusMapping.map((status) => (
                  <li key={status.sourceId}>
                    {status.name} ·{" "}
                    {status.targets.length
                      ? `${status.targets.length} ${locale === "ru" ? "совпадений" : "matches"}`
                      : locale === "ru"
                        ? "нет соответствия"
                        : "no mapping"}
                  </li>
                ))}
              </ul>
              <p className="ui-field__hint">
                {locale === "ru"
                  ? "Существующие задачи не преобразуются. Для переноса понадобится отдельно согласовать статусы, поля, права и интеграции."
                  : "Existing tickets are not converted. A separate migration must agree status, field, permission and integration mappings."}
              </p>
            </>
          ) : null}
          <label>
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={apply.isPending}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            {locale === "ru"
              ? "Применить только настройку создания этого типа"
              : "Apply only this type's creation setting"}
          </label>
          <div className="workflow-settings-actions">
            <Button type="button" loading={apply.isPending} disabled={!acknowledged} onClick={() => apply.mutate()}>
              {preview.data.creationEnabled
                ? locale === "ru"
                  ? "Скрыть из создания"
                  : "Hide from creation"
                : locale === "ru"
                  ? "Вернуть в создание"
                  : "Enable creation"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={apply.isPending}
              onClick={() => {
                preview.reset();
                setAcknowledged(false);
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
