import { FloppyDisk } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import type { SavedFilter } from "@yourtask/contracts";
import { useFilters, useSaveFilter } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import "./filter-templates.css";

type Props = {
  query: string;
  onApply: (query: string, filter: SavedFilter) => void;
  spaceId?: string | undefined;
  pickerOnly?: boolean;
  builtin?: { value: string; change(value: string): void; options: ReactNode };
};

// Selecting only changes the draft. Never submit the surrounding board or command form.
export function FilterTemplates({ query, onApply, spaceId, pickerOnly, builtin }: Props) {
  const { t, locale } = useI18n();
  const filters = useFilters(spaceId);
  const save = useSaveFilter();
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState("");
  const items = filters.data?.items ?? [];
  const selected = items.find((f) => f.id === picked && f.query === query) ?? items.find((f) => f.query === query);
  const duplicate = items.some(
    (f) => !f.shared && f.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  );
  const canSave = Boolean(name.trim() && query.trim() && !duplicate && !save.isPending && filters.data);
  function submit() {
    if (!canSave) return;
    save.mutate(
      { name: name.trim(), query: query.trim(), shared: false, spaceId: null },
      {
        onSuccess(f) {
          setPicked(f.id);
          setName("");
          setEditing(false);
        },
      },
    );
  }
  return (
    <div className="filter-templates">
      <Select
        label={t(builtin ? "board.presets.label" : "search.filters")}
        disabled={!builtin && !items.length}
        value={builtin?.value || (selected ? "saved:" + selected.id : "")}
        onChange={(event) => {
          const value = event.target.value;
          const filter = items.find((f) => "saved:" + f.id === value);
          builtin?.change(filter ? "" : value);
          setPicked(filter?.id ?? "");
          if (filter) onApply(filter.query, filter);
        }}
      >
        <option value="">
          {t(!builtin && !items.length && filters.isSuccess ? "search.noFilters" : "board.presets.placeholder")}
        </option>
        {[false, true].map((shared) => {
          const group = items.filter((f) => f.shared === shared);
          return group.length ? (
            <optgroup key={String(shared)} label={t(shared ? "search.shared" : "search.mine")}>
              {group.map((f) => (
                <option key={f.id} value={"saved:" + f.id} title={f.query}>
                  {f.name}
                  {f.shared && f.owner ? " · " + f.owner.name : ""}
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
        {builtin && (
          <optgroup label={locale === "ru" ? "Готовые шаблоны" : "Built-in templates"}>{builtin.options}</optgroup>
        )}
      </Select>
      {!pickerOnly && !editing && (
        <Button
          type="button"
          variant="secondary"
          disabled={!query.trim() || !filters.data}
          aria-label={t("search.save")}
          title={t("search.save")}
          onClick={() => {
            save.reset();
            setEditing(true);
          }}
        >
          <FloppyDisk aria-hidden="true" size={17} />
        </Button>
      )}
      {filters.isError && (
        <button className="link-button" type="button" onClick={() => void filters.refetch()}>
          {t("common.retry")}
        </button>
      )}
      {editing && (
        <div className="filter-templates__save">
          <Input
            autoFocus
            label={t("search.filterName")}
            maxLength={200}
            value={name}
            disabled={save.isPending}
            error={
              duplicate
                ? locale === "ru"
                  ? "Уже есть фильтр с таким именем"
                  : "This name is already in use"
                : undefined
            }
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                submit();
              }
              if (e.key === "Escape" && !save.isPending) {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <Button type="button" variant="secondary" disabled={!canSave} loading={save.isPending} onClick={submit}>
            {t("search.save")}
          </Button>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>
            {t("common.cancel")}
          </Button>
          {save.isError && (
            <span className="ui-field__error" role="alert">
              {errorText(save.error)}
            </span>
          )}
        </div>
      )}
      {!editing && save.data && save.variables?.query === query.trim() && (
        <small role="status">{t("search.saved", { name: save.data.name })}</small>
      )}
    </div>
  );
}
