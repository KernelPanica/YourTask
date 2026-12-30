import { Check, Plus, TreeStructure } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useTicketTypes } from "../../api/hooks";
import { Button, Dialog, Input } from "../../components/ui";
import { ButtonMenu } from "../../components/ui/ButtonMenu";
import { TypeMark } from "../setup/shared";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import type { HierarchyView } from "./hierarchy-selection";
import "./board-views.css";
export function BoardHierarchyViews({
  boardId,
  canEdit,
  onChange,
}: {
  boardId: string;
  canEdit: boolean;
  onChange(view: HierarchyView | null): void;
}) {
  const { locale } = useI18n(),
    ru = locale === "ru",
    errorText = useErrorText();
  const client = useQueryClient();
  const path = `/api/v1/boards/${encodeURIComponent(boardId)}/hierarchy-views`;
  const views = useQuery({
    queryKey: ["board-hierarchy-views", boardId],
    queryFn: () => api<{ items: HierarchyView[] }>(path),
  });
  const types = useTicketTypes();
  const [params, setParams] = useSearchParams();
  const picked = params.get("hierarchyView") ?? "";
  const [creating, setCreating] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [typeIds, setTypeIds] = useState<string[]>([]);
  const [mode, setMode] = useState<"roots" | "levels" | "all">("roots");
  const [levels, setLevels] = useState("1");
  const childDepth = mode === "all" ? -1 : mode === "roots" ? 0 : Number(levels);
  const validDepth = mode !== "levels" || (Number.isInteger(childDepth) && childDepth >= 1 && childDepth <= 50);
  const save = useMutation({
    mutationFn: () =>
      api<HierarchyView>(path, { method: "POST", body: JSON.stringify({ name: name.trim(), typeIds, childDepth }) }),
    onSuccess: async (created) => {
      await client.invalidateQueries({ queryKey: ["board-hierarchy-views", boardId] });
      choose(created.id);
      setCreating(false);
    },
  });
  const current = views.data?.items.find((view) => view.id === picked);
  const rawDepth = params.get("hierarchyDepth");
  const overrideDepth = rawDepth !== null && /^-?\d+$/.test(rawDepth) ? Number(rawDepth) : null;
  const effectiveDepth =
    overrideDepth !== null && overrideDepth >= -1 && overrideDepth <= 50 ? overrideDepth : current?.childDepth;
  useEffect(() => {
    onChange(current ? { ...current, childDepth: effectiveDepth! } : null);
  }, [current, effectiveDepth, onChange]);
  const choose = (id: string, childDepth?: number) => {
    const next = new URLSearchParams(params);
    if (id) next.set("hierarchyView", id);
    else next.delete("hierarchyView");
    if (childDepth !== undefined) next.set("hierarchyDepth", String(childDepth));
    else next.delete("hierarchyDepth");
    setParams(next, { replace: true });
  };
  const title = ru ? "Набор типов и глубина" : "Type set and depth";
  const newLabel = ru ? "Новый набор" : "New type set";
  const labelDepth = (value: number) =>
    value === -1
      ? ru
        ? "Все уровни"
        : "All levels"
      : value === 0
        ? ru
          ? "Только корневые"
          : "Roots only"
        : ru
          ? `Глубина ${value}`
          : `Depth ${value}`;
  if (!canEdit && !views.data?.items.length && !views.error) return null;
  return (
    <section className="board-hierarchy-views" aria-label={ru ? "Иерархия доски" : "Board hierarchy"}>
      <ButtonMenu
        label={current?.name ?? (ru ? "Иерархия" : "Hierarchy")}
        active={Boolean(current)}
        title={title}
        icon={<TreeStructure aria-hidden size={18} />}
      >
        {(close) => (
          <>
            <h3>{title}</h3>
            <button
              type="button"
              className="button-menu__item"
              aria-pressed={!current}
              onClick={() => {
                choose("");
                close();
              }}
            >
              {ru ? "Все карточки" : "All cards"}
              {!current && <Check aria-hidden size={18} />}
            </button>
            {views.data?.items.map((view) => {
              const selected = current?.id === view.id;
              const labels = types.data?.items
                .filter((type) => view.typeIds.includes(type.id))
                .map((type) => type.name);
              return (
                <button
                  type="button"
                  className="button-menu__item"
                  key={view.id}
                  aria-pressed={selected}
                  aria-label={view.name}
                  onClick={() => {
                    choose(view.id);
                    close();
                  }}
                >
                  <span>
                    {view.name}
                    <small>
                      {[labels?.join(", "), labelDepth(selected ? effectiveDepth! : view.childDepth)]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  {selected && <Check aria-hidden size={18} />}
                </button>
              );
            })}
            {current && (
              <div className="button-menu__group">
                <button
                  type="button"
                  className="button-menu__item"
                  onClick={() => {
                    choose(current.id, -1);
                    close();
                  }}
                >
                  {ru ? "Раскрыть всех детей" : "Expand all children"}
                </button>
                <button
                  type="button"
                  className="button-menu__item"
                  onClick={() => {
                    choose(current.id, 0);
                    close();
                  }}
                >
                  {ru ? "Свернуть всех детей" : "Collapse all children"}
                </button>
              </div>
            )}
            {canEdit && (
              <div className="button-menu__group">
                <button
                  type="button"
                  className="button-menu__item"
                  onClick={() => {
                    close();
                    save.reset();
                    setName("");
                    setTypeIds([]);
                    setMode("roots");
                    setLevels("1");
                    setCreating(true);
                  }}
                >
                  <Plus aria-hidden size={17} />
                  {newLabel}
                </button>
              </div>
            )}
          </>
        )}
      </ButtonMenu>
      <Notice error={views.error ? errorText(views.error) : null} onDismiss={() => void views.refetch()} />
      <Dialog
        className="board-view-dialog board-hierarchy-dialog"
        open={canEdit && creating}
        title={ru ? "Новый набор типов" : "New type set"}
        onClose={() => {
          if (!save.isPending) setCreating(false);
        }}
        initialFocus={nameInput}
      >
        <form
          className="board-hierarchy-views__editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && validDepth && typeIds.length && !save.isPending) save.mutate();
          }}
        >
          <Input
            ref={nameInput}
            label={ru ? "Название представления" : "View name"}
            placeholder={ru ? "Например, эпики и задачи" : "For example, epics and tasks"}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
          />
          <fieldset>
            <legend>{ru ? "Типы корневых карточек" : "Root ticket types"}</legend>
            <div className="board-hierarchy-types">
              {types.data?.items.map((type) => (
                <label key={type.id}>
                  <input
                    type="checkbox"
                    value={type.id}
                    checked={typeIds.includes(type.id)}
                    onChange={(event) =>
                      setTypeIds(event.target.checked ? [...typeIds, type.id] : typeIds.filter((id) => id !== type.id))
                    }
                  />
                  {type.color && (
                    <TypeMark icon={type.icon} color={type.color} iconColor={type.iconColor ?? null} size={14} />
                  )}
                  <span>{type.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>{ru ? "Дочерние карточки" : "Child issues"}</legend>
            <div className="board-hierarchy-depth">
              {(["roots", "levels", "all"] as const).map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="depth"
                    value={value}
                    checked={value === mode}
                    onChange={() => setMode(value)}
                  />
                  {value === "roots"
                    ? ru
                      ? "Скрыть"
                      : "Hide"
                    : value === "levels"
                      ? ru
                        ? "До уровня"
                        : "Limit depth"
                      : labelDepth(-1)}
                </label>
              ))}
            </div>
            {mode === "levels" && (
              <Input
                label={ru ? "Глубина от 1 до 50" : "Depth from 1 to 50"}
                type="number"
                min={1}
                max={50}
                required
                value={levels}
                onChange={(event) => setLevels(event.target.value)}
              />
            )}
          </fieldset>
          <Notice
            error={save.error || types.error ? errorText(save.error ?? types.error) : null}
            onDismiss={() => save.reset()}
          />
          <div className="board-view-dialog__actions">
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setCreating(false)}>
              {ru ? "Отмена" : "Cancel"}
            </Button>
            <Button
              type="submit"
              disabled={!name.trim() || !typeIds.length || !validDepth || save.isPending}
              loading={save.isPending}
            >
              {ru ? "Сохранить и применить" : "Save and apply"}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
