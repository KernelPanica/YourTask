import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TicketField } from "@yourtask/contracts";
import { api } from "../../api/client";
import { Button, Input } from "../../components/ui";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
export interface CardFieldGroup {
  id: string;
  name: string;
  fieldKeys: string[];
  collapsed: boolean;
}
interface Layout {
  groups: CardFieldGroup[];
  version: number;
  inherited: boolean;
  canEdit: boolean;
}
const path = (typeId: string, spaceId: string) =>
  `/api/v1/ticket-types/${encodeURIComponent(typeId)}/card-layout?spaceId=${encodeURIComponent(spaceId)}`;
export const useCardLayout = (typeId: string, spaceId: string) =>
  useQuery({ queryKey: ["card-layout", typeId, spaceId], queryFn: () => api<Layout>(path(typeId, spaceId)) });
export function CardLayoutSettings({
  typeId,
  spaceId,
  fields,
}: {
  typeId: string;
  spaceId: string;
  fields: TicketField[];
}) {
  const layout = useCardLayout(typeId, spaceId);
  const { locale } = useI18n();
  if (!layout.data?.canEdit) return null;
  return (
    <details>
      <summary>{locale === "ru" ? "Группы и порядок полей" : "Field groups and order"}</summary>
      <Editor
        key={`${layout.data.version}:${layout.data.inherited}`}
        typeId={typeId}
        spaceId={spaceId}
        layout={layout.data}
        fields={fields}
      />
    </details>
  );
}
function Editor({
  typeId,
  spaceId,
  layout,
  fields,
}: {
  typeId: string;
  spaceId: string;
  layout: Layout;
  fields: TicketField[];
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [groups, setGroups] = useState(layout.groups);
  const save = useMutation({
    mutationFn: () =>
      api<Layout>(path(typeId, spaceId), { method: "PUT", body: JSON.stringify({ version: layout.version, groups }) }),
    onSuccess: (value) => client.setQueryData(["card-layout", typeId, spaceId], value),
  });
  const update = (index: number, patch: Partial<CardFieldGroup>) =>
    setGroups(groups.map((group, i) => (i === index ? { ...group, ...patch } : group)));
  const move = (index: number, delta: number) => {
    const next = [...groups];
    const other = index + delta;
    if (other < 0 || other >= groups.length) return;
    [next[index], next[other]] = [next[other]!, next[index]!];
    setGroups(next);
  };
  return (
    <div className="form-stack">
      <p className="ui-field__hint">
        {locale === "ru"
          ? "Настройка действует для этого типа в текущем пространстве. Обязательные поля перехода остаются в форме перехода."
          : "Applies to this type in the current space. Required transition inputs remain in the transition form."}
      </p>
      {groups.map((group, index) => (
        <fieldset className="form-stack plain-fieldset" key={group.id} disabled={save.isPending}>
          <Input
            label={locale === "ru" ? "Группа" : "Group"}
            maxLength={100}
            value={group.name}
            onChange={(event) => update(index, { name: event.target.value })}
          />
          <CheckboxPicker
            label={t("ticket.fields")}
            value={group.fieldKeys}
            options={fields
              .filter(
                (field) =>
                  group.fieldKeys.includes(field.key) || !groups.some((item) => item.fieldKeys.includes(field.key)),
              )
              .map((field) => ({ id: field.key, label: field.name }))}
            onChange={(fieldKeys) => update(index, { fieldKeys })}
          />
          {group.fieldKeys.map((key, fieldIndex) => (
            <div className="ticket-type-actions" key={key}>
              <span>{fields.find((field) => field.key === key)?.name ?? key}</span>
              <Button
                type="button"
                variant="ghost"
                disabled={fieldIndex === 0}
                onClick={() => {
                  const keys = [...group.fieldKeys];
                  [keys[fieldIndex - 1], keys[fieldIndex]] = [keys[fieldIndex]!, keys[fieldIndex - 1]!];
                  update(index, { fieldKeys: keys });
                }}
                aria-label={`${locale === "ru" ? "Выше" : "Move up"}: ${key}`}
              >
                ↑
              </Button>
            </div>
          ))}
          <label>
            <input
              type="checkbox"
              checked={group.collapsed}
              onChange={(event) => update(index, { collapsed: event.target.checked })}
            />
            {locale === "ru" ? "Сворачивать по умолчанию" : "Collapse by default"}
          </label>
          <div className="ticket-type-actions">
            <Button type="button" variant="secondary" disabled={index === 0} onClick={() => move(index, -1)}>
              ↑
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={index === groups.length - 1}
              onClick={() => move(index, 1)}
            >
              ↓
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setGroups(groups.filter((item) => item.id !== group.id))}
            >
              {t("common.delete")}
            </Button>
          </div>
        </fieldset>
      ))}
      {save.isError ? <Notice error={errorText(save.error)} onDismiss={save.reset} /> : null}
      <div className="ticket-type-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={groups.length >= 30 || save.isPending}
          onClick={() =>
            setGroups([
              ...groups,
              {
                id: crypto.randomUUID(),
                name: locale === "ru" ? "Новая группа" : "New group",
                fieldKeys: [],
                collapsed: false,
              },
            ])
          }
        >
          {locale === "ru" ? "Добавить группу" : "Add group"}
        </Button>
        <Button
          type="button"
          loading={save.isPending}
          disabled={groups.some((group) => !group.name.trim())}
          onClick={() => save.mutate()}
        >
          {t("ticket.save")}
        </Button>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={() => setGroups(layout.groups)}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
