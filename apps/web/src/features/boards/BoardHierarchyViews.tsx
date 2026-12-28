import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useTicketTypes } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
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
  const [name, setName] = useState("");
  const [typeIds, setTypeIds] = useState<string[]>([]);
  const [depth, setDepth] = useState("0");
  const save = useMutation({
    mutationFn: () => api(path, { method: "POST", body: JSON.stringify({ name, typeIds, childDepth: Number(depth) }) }),
    onSuccess: async () => {
      setName("");
      await client.invalidateQueries({ queryKey: ["board-hierarchy-views", boardId] });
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
  return (
    <section className="board-hierarchy-views" aria-label={ru ? "Иерархия доски" : "Board hierarchy"}>
      <Select
        label={ru ? "Представление" : "Preset"}
        aria-label={ru ? "Набор типов и глубина" : "Type set and depth"}
        value={picked}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">{ru ? "Все карточки" : "All cards"}</option>
        {views.data?.items.map((view) => (
          <option key={view.id} value={view.id}>
            {view.name}
          </option>
        ))}
      </Select>
      {(canEdit || current) && (
        <details className="board-hierarchy-views__advanced">
          <summary>{ru ? "Набор типов и глубина" : "Type set and depth"}</summary>
          {current && (
            <div className="form-row">
              <Button type="button" variant="secondary" onClick={() => choose(current.id, -1)}>
                {ru ? "Раскрыть всех детей" : "Expand all children"}
              </Button>
              <Button type="button" variant="secondary" onClick={() => choose(current.id, 0)}>
                {ru ? "Свернуть всех детей" : "Collapse all children"}
              </Button>
            </div>
          )}
          {canEdit && (
            <details>
              <summary>{ru ? "Сохранить набор типов" : "Save a type set"}</summary>
              <div className="form-stack board-hierarchy-views__editor">
                <Input
                  label={ru ? "Название представления" : "View name"}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={200}
                />
                <Select
                  multiple
                  label={ru ? "Типы корневых карточек" : "Root ticket types"}
                  value={typeIds}
                  onChange={(event) => setTypeIds(Array.from(event.target.selectedOptions, (option) => option.value))}
                >
                  {types.data?.items.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.name}
                    </option>
                  ))}
                </Select>
                <Input
                  type="number"
                  min={-1}
                  max={50}
                  label={ru ? "Глубина детей (-1 — все)" : "Child depth (-1 means all)"}
                  value={depth}
                  onChange={(event) => setDepth(event.target.value)}
                />
                <Button
                  type="button"
                  disabled={!name.trim() || !typeIds.length || !depth || save.isPending}
                  onClick={() => save.mutate()}
                >
                  {ru ? "Сохранить" : "Save"}
                </Button>
              </div>
            </details>
          )}
        </details>
      )}
      <Notice
        error={save.error || views.error ? errorText(save.error ?? views.error) : null}
        onDismiss={() => save.reset()}
      />
    </section>
  );
}
