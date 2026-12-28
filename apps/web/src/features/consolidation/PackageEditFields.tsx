import { PRIORITIES, type ConsolidationCommand, type FieldValue } from "@yourtask/contracts";
import { useFields, usePeople, useTicketTypes } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { ValueEditor } from "../setup/fieldValues";
export type StatusGroup = {
  id: string;
  name: string;
  keys: string[];
  statuses: { name: string; category: string; outcomes: string[] }[];
};
type Edit = Extract<ConsolidationCommand["action"], { kind: "edit" }>;
export function PackageEditFields({
  value,
  onChange,
  groups,
  typeIds,
  rights,
}: {
  value: Edit;
  onChange(value: Edit): void;
  groups: StatusGroup[];
  typeIds: string[];
  rights: { edit: boolean; status: boolean; assign: boolean; dates: boolean };
}) {
  const { locale, t } = useI18n(),
    ru = locale === "ru",
    people = usePeople(),
    fields = useFields(),
    types = useTicketTypes();
  const patch = (part: Partial<Edit["patch"]>) => onChange({ ...value, patch: { ...value.patch, ...part } });
  const available = (fields.data?.items ?? []).filter((field) =>
    typeIds.every((id) => types.data?.items.find((type) => type.id === id)?.fieldIds.includes(field.id)),
  );
  return (
    <div className="form-stack">
      <p>
        {ru
          ? "Отметьте только нужные изменения. Статусы применяются штатными переходами; ошибка любого тикета отменит весь пакет."
          : "Choose only the intended changes. Statuses use ordinary validated transitions; any ticket failure rolls back the entire package."}
      </p>
      {rights.status && groups.length ? (
        <fieldset className="package-edit__groups">
          <legend>
            {ru ? "Отдельные целевые статусы по пространству и типу" : "Status targets by space and type"}
          </legend>
          {groups.map((group) => {
            const target = value.statusTargets?.find((target) => target.keys.some((key) => group.keys.includes(key)));
            const status = group.statuses.find((s) => s.name === target?.status);
            return (
              <div className="form-stack" key={group.id}>
                <Select
                  label={`${group.name} (${group.keys.length})`}
                  value={target?.status ?? ""}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      statusTargets: [
                        ...(value.statusTargets ?? []).filter(
                          (target) => !target.keys.some((key) => group.keys.includes(key)),
                        ),
                        ...(event.target.value ? [{ keys: group.keys, status: event.target.value }] : []),
                      ],
                    })
                  }
                >
                  <option value="">{ru ? "Оставить текущие статусы" : "Keep current statuses"}</option>
                  {group.statuses.map((status) => (
                    <option key={status.name} value={status.name}>
                      {status.name}
                    </option>
                  ))}
                </Select>
                {status?.outcomes.length ? (
                  <Select
                    label={ru ? `Исход: ${group.name}` : `Outcome: ${group.name}`}
                    value={target?.outcome ?? ""}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        statusTargets:
                          value.statusTargets?.map((row) =>
                            row === target ? { ...row, outcome: event.target.value } : row,
                          ) ?? [],
                      })
                    }
                  >
                    <option value="">{ru ? "Выберите исход явно" : "Choose the outcome explicitly"}</option>
                    {status.outcomes.map((outcome) => (
                      <option key={outcome}>{outcome}</option>
                    ))}
                  </Select>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ) : null}
      {rights.edit ? (
        <Select
          label={ru ? "Общий приоритет" : "Common priority"}
          value={value.patch.priority ?? ""}
          onChange={(event) => {
            const next = { ...value.patch };
            if (event.target.value) next.priority = event.target.value as Edit["patch"]["priority"] & string;
            else delete next.priority;
            onChange({ ...value, patch: next });
          }}
        >
          <option value="">{ru ? "Оставить текущий" : "Keep current"}</option>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {t(`ticket.priority.${priority}` as MessageKey)}
            </option>
          ))}
        </Select>
      ) : null}
      {rights.assign ? (
        <Select
          label={ru ? "Заменить исполнителей" : "Replace assignees"}
          value={value.patch.assigneeIds === undefined ? "" : (value.patch.assigneeIds[0] ?? "none")}
          onChange={(event) => {
            const next = { ...value.patch };
            if (!event.target.value) delete next.assigneeIds;
            else next.assigneeIds = event.target.value === "none" ? [] : [event.target.value];
            onChange({ ...value, patch: next });
          }}
        >
          <option value="">{ru ? "Оставить текущих" : "Keep current"}</option>
          <option value="none">{ru ? "Снять всех" : "Remove all"}</option>
          {people.data?.items.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      ) : null}
      {rights.dates ? (
        <>
          {(["startDate", "endDate"] as const).map((key) => (
            <div key={key}>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={value.dates?.[key] !== undefined}
                  onChange={(event) => {
                    const dates = { ...value.dates };
                    if (event.target.checked) dates[key] = null;
                    else delete dates[key];
                    const next = { ...value };
                    if (Object.keys(dates).length) next.dates = dates;
                    else delete next.dates;
                    onChange(next);
                  }}
                />
                {ru
                  ? key === "startDate"
                    ? "Изменить дату начала"
                    : "Изменить дату окончания"
                  : key === "startDate"
                    ? "Change start date"
                    : "Change end date"}
              </label>
              {value.dates?.[key] !== undefined ? (
                <Input
                  type="date"
                  label={
                    ru
                      ? key === "startDate"
                        ? "Новая дата начала (пусто — очистить)"
                        : "Новая дата окончания (пусто — очистить)"
                      : key === "startDate"
                        ? "New start date (blank clears it)"
                        : "New end date (blank clears it)"
                  }
                  value={value.dates[key] ?? ""}
                  onChange={(event) =>
                    onChange({ ...value, dates: { ...value.dates, [key]: event.target.value || null } })
                  }
                />
              ) : null}
            </div>
          ))}
        </>
      ) : null}
      {rights.edit ? (
        <>
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={value.tags !== undefined}
              onChange={(event) => {
                const next = { ...value };
                if (event.target.checked) next.tags = [];
                else delete next.tags;
                onChange(next);
              }}
            />
            {ru ? "Заменить все метки" : "Replace all tags"}
          </label>
          {value.tags !== undefined ? (
            <Input
              label={
                ru ? "Новые метки через запятую (пусто — очистить)" : "New comma-separated tags (blank clears them)"
              }
              value={value.tags.join(", ")}
              onChange={(event) =>
                onChange({
                  ...value,
                  tags: [
                    ...new Set(
                      event.target.value
                        .split(",")
                        .map((tag) => tag.trim())
                        .filter(Boolean),
                    ),
                  ],
                })
              }
            />
          ) : null}
          <Select
            label={ru ? "Добавить изменение поля" : "Add a field change"}
            value=""
            onChange={(event) => {
              if (event.target.value) patch({ values: { ...value.patch.values, [event.target.value]: null } });
            }}
          >
            <option value="">{ru ? "Выберите общее поле" : "Choose a shared field"}</option>
            {available
              .filter((field) => !(field.key in (value.patch.values ?? {})))
              .map((field) => (
                <option key={field.key} value={field.key}>
                  {field.name}
                </option>
              ))}
          </Select>
          {Object.entries(value.patch.values ?? {}).map(([key, current]) => {
            const field = available.find((field) => field.key === key);
            return field ? (
              <div className="form-stack" key={key}>
                <ValueEditor
                  field={field}
                  value={current as FieldValue}
                  onChange={(newValue) => patch({ values: { ...value.patch.values, [key]: newValue } })}
                />
                <Button
                  variant="ghost"
                  onClick={() => {
                    const values = { ...value.patch.values };
                    delete values[key];
                    patch({ values });
                  }}
                >
                  {ru ? `Убрать изменение «${field.name}»` : `Remove “${field.name}” change`}
                </Button>
              </div>
            ) : null;
          })}
        </>
      ) : null}
    </div>
  );
}
