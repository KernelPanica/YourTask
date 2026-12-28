import { PackageResult } from "./PackageResult";
import { PackageEditFields, type StatusGroup } from "./PackageEditFields";
import "./consolidation-actions.css";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConsolidationCommand, ConsolidationPackageResult } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import { useSpaces } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
type Kind = ConsolidationCommand["action"]["kind"];
type Review = {
  packageResult?: ConsolidationPackageResult;
  id: string;
  count: number;
  affected: number;
  action: string;
  items: { key: string; title: string; version: number; spaceId: string; statusId: string }[];
  changes?: { key: string; fields: { field: string; before: string; after: string }[] }[];
};
const labels: Record<Kind, [string, string]> = {
  transfer: ["Перенести в пространство", "Transfer to space"],
  merge: ["Объединить явные дубли", "Merge explicit duplicates"],
  clone: ["Клонировать", "Clone"],
  parents: ["Изменить родителей", "Change parents"],
  edit: ["Изменить поля", "Edit fields"],
  archive: ["Архивировать", "Archive"],
  unarchive: ["Вернуть из архива", "Unarchive"],
  trash: ["В корзину", "Move to trash"],
  restore: ["Восстановить из корзины", "Restore from trash"],
};
export function ConsolidationActions({
  keys,
  query,
  sourceSpaceIds,
  onComplete,
  actionOverride,
  selectionOverride,
  initialAction,
}: {
  actionOverride?: ConsolidationCommand["action"] | undefined;
  selectionOverride?: ConsolidationCommand["selection"] | undefined;
  initialAction?: Kind | undefined;
  keys: string[];
  query?: string | undefined;
  sourceSpaceIds?: string[] | undefined;
  onComplete?: () => void;
}) {
  const { locale } = useI18n(),
    ru = locale === "ru",
    errorText = useErrorText(),
    client = useQueryClient(),
    spaces = useSpaces();
  const [open, setOpen] = useState(Boolean(actionOverride)),
    [all, setAll] = useState(false),
    [children, setChildren] = useState(false),
    [excluded, setExcluded] = useState<string[]>([]);
  const [explicitKeys, setExplicitKeys] = useState("");
  const [kind, setKind] = useState<Kind>(actionOverride?.kind ?? initialAction ?? "transfer"),
    [target, setTarget] = useState(""),
    [reason, setReason] = useState(""),
    [statusMap, setStatusMap] = useState<Record<string, string>>({});
  const [trashChildren, setTrashChildren] = useState<"keep" | "delete" | "grandparent" | "relink">("keep");
  const [cloneLinks, setCloneLinks] = useState(false),
    [cloneChildren, setCloneChildren] = useState(false),
    [parent, setParent] = useState(""),
    [parentMode, setParentMode] = useState<"add" | "remove" | "replace">("add");
  const [groups, setGroups] = useState<{ masterKey: string; duplicateKeys: string[] }[]>([]),
    [master, setMaster] = useState(""),
    [duplicates, setDuplicates] = useState<string[]>([]),
    [preserve, setPreserve] = useState(false);
  const [review, setReview] = useState<{ data: Review; input: string } | null>(null),
    [applied, setApplied] = useState<{
      packageResult?: ConsolidationPackageResult;
      id: string;
      keys: string[];
      remaining?: {
        spaceId: string;
        tickets: number;
        archivedTickets: number;
        trashedTickets: number;
        deletionAllowed: false;
      }[];
    } | null>(null);
  const [editAction, setEditAction] = useState<Extract<ConsolidationCommand["action"], { kind: "edit" }>>({
    kind: "edit",
    patch: {},
  });
  const baseSelection: ConsolidationCommand["selection"] = {
    ...(selectionOverride ??
      (sourceSpaceIds
        ? explicitKeys.trim()
          ? {
              keys: explicitKeys
                .split(/[\s,;]+/)
                .map((key) => key.trim().toUpperCase())
                .filter(Boolean),
            }
          : { sourceSpaceIds }
        : all && query !== undefined
          ? { query }
          : { keys })),
    excludeKeys: [...new Set([...(selectionOverride?.excludeKeys ?? []), ...excluded])],
    includeDescendants: children || Boolean(selectionOverride?.includeDescendants),
  };
  const caps = useQuery({
    queryKey: ["consolidation-capabilities", JSON.stringify(baseSelection)],
    queryFn: () =>
      api<{
        count: number;
        maximum: number;
        selectionDigest: string;
        statusGroups: StatusGroup[];
        editRights: { edit: boolean; status: boolean; assign: boolean; dates: boolean };
        items: { key: string; title: string; typeId: string }[];
        allowed: Record<Kind, boolean>;
      }>("/api/v1/consolidation/capabilities", {
        method: "POST",
        body: JSON.stringify({ selection: baseSelection, action: { kind: "clone", children: false, links: false } }),
      }),
    enabled:
      open &&
      Boolean(baseSelection.keys?.length || baseSelection.sourceSpaceIds?.length || baseSelection.query !== undefined),
    retry: false,
  });
  useEffect(() => {
    setEditAction((value) => {
      const next = { ...value };
      delete next.statusTargets;
      return next;
    });
  }, [caps.data?.selectionDigest]);
  const selection = {
    ...baseSelection,
    ...(caps.data?.selectionDigest ? { expectedDigest: caps.data.selectionDigest } : {}),
  };
  const action: ConsolidationCommand["action"] =
    actionOverride ??
    (kind === "transfer"
      ? { kind, targetSpaceId: target, statusMap, reason }
      : kind === "merge"
        ? { kind, groups, preserveAllSourceContent: preserve }
        : kind === "clone"
          ? { kind, children: cloneChildren, links: cloneLinks }
          : kind === "parents"
            ? { kind, mode: parentMode, parentKey: parent.trim().toUpperCase() || null }
            : kind === "archive"
              ? { kind, reason: "unmarked" }
              : kind === "unarchive" || kind === "restore"
                ? { kind }
                : kind === "trash"
                  ? { kind, children: trashChildren, ...(parent ? { targetKey: parent } : {}) }
                  : editAction);
  const command: ConsolidationCommand = { selection, action },
    serialized = JSON.stringify(command);
  const mappings = useMutation({
    mutationFn: () =>
      api<{
        items: {
          sourceStatusId: string;
          sourceName: string;
          typeId: string;
          targets: { id: string; name: string }[];
        }[];
      }>("/api/v1/consolidation/mappings", { method: "POST", body: JSON.stringify(command) }),
  });
  const clearUnavailableReview = (error: unknown) => {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      setReview(null);
      setApplied(null);
    }
  };
  const preview = useMutation({
    mutationFn: (body: ConsolidationCommand) =>
      api<Review>("/api/v1/consolidation/preview", { method: "POST", body: JSON.stringify(body) }),
    onError: clearUnavailableReview,
    onSuccess: (data, body) => {
      setReview({ data, input: JSON.stringify(body) });
      setApplied(null);
      confirm.reset();
      undo.reset();
      cancel.reset();
    },
  });
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["tickets"] });
    await client.invalidateQueries({ queryKey: ["boards"] });
    await client.invalidateQueries({ queryKey: ["search"] });
  };
  const confirm = useMutation({
    mutationFn: (id: string) =>
      api<{
        id: string;
        keys: string[];
        packageResult?: ConsolidationPackageResult;
        remaining?: {
          spaceId: string;
          tickets: number;
          archivedTickets: number;
          trashedTickets: number;
          deletionAllowed: false;
        }[];
      }>(`/api/v1/consolidation/${id}/confirm`, { method: "POST" }),
    onError: clearUnavailableReview,
    onSuccess: async (result) => {
      setApplied(result);
      await refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/api/v1/consolidation/${id}/cancel`, { method: "POST" }),
    onSuccess: () => setReview(null),
  });
  const undo = useMutation({
    mutationFn: (id: string) =>
      api<{ packageResult?: ConsolidationPackageResult }>(`/api/v1/consolidation/${id}/undo`, { method: "POST" }),
    onError: clearUnavailableReview,
    onSuccess: async () => {
      await refresh();
      onComplete?.();
    },
  });
  useEffect(() => {
    setExcluded([]);
    setReview(null);
    setApplied(null);
    preview.reset();
    confirm.reset();
    cancel.reset();
    undo.reset();
  }, [JSON.stringify(keys), query, JSON.stringify(sourceSpaceIds), JSON.stringify(selectionOverride)]);
  const explain = (error: unknown) =>
    error instanceof ApiError && error.problem?.detail
      ? `${errorText(error)}: ${error.problem.detail}`
      : errorText(error);
  const used = new Set(groups.flatMap((group) => [group.masterKey, ...group.duplicateKeys]));
  const pending = preview.isPending || confirm.isPending || cancel.isPending || undo.isPending;
  const outcomeError = confirm.error ?? undo.error ?? preview.error;
  const packageResult = outcomeError
    ? outcomeError instanceof ApiError
      ? outcomeError.problem?.packageResult
      : undefined
    : (undo.data?.packageResult ?? applied?.packageResult ?? review?.data.packageResult);
  if (
    !keys.length &&
    !sourceSpaceIds?.length &&
    query === undefined &&
    selectionOverride?.query === undefined &&
    !selectionOverride?.keys?.length
  )
    return null;
  return (
    <details className="consolidation-actions" onToggle={(event) => setOpen(event.currentTarget.open)} open={open}>
      <summary>
        {ru
          ? "Проверенный пакет: перенос, дубли и восстановление"
          : "Reviewed package: transfer, duplicates and recovery"}
      </summary>
      {open && (
        <div className="consolidation-actions__body">
          <p>
            {ru
              ? "Пакет выполняется целиком только после отдельного подтверждения. Новые права не выдаются, пространства не удаляются."
              : "The whole package runs only after a separate confirmation. Permissions are preserved and spaces are retained."}
          </p>
          {sourceSpaceIds && (
            <Input
              label={
                ru ? "Ключи отдельного пакета (пусто — всё содержимое)" : "Package keys (blank means all contents)"
              }
              value={explicitKeys}
              onChange={(event) => setExplicitKeys(event.target.value)}
            />
          )}
          {query !== undefined && !selectionOverride && (
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={all}
                disabled={pending}
                onChange={(event) => {
                  setAll(event.target.checked);
                  setExcluded([]);
                }}
              />
              {ru
                ? "Все результаты текущего фильтра, а не только выбранная страница"
                : "All current filter results, beyond this page"}
            </label>
          )}
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={children}
              disabled={pending}
              onChange={(event) => setChildren(event.target.checked)}
            />
            {ru
              ? "Включить потомков (общие дети учитываются один раз)"
              : "Include descendants (shared children count once)"}
          </label>
          {caps.data && (
            <>
              <p>
                {ru ? "В согласованный пакет включено" : "Included in the reviewed package"}: {caps.data.count}
              </p>
              <Button
                variant="ghost"
                disabled={pending || caps.isFetching}
                onClick={() => {
                  setReview(null);
                  void caps.refetch();
                }}
              >
                {ru ? "Повторно проверить состав выбора" : "Recheck selection membership"}
              </Button>
              <ul>
                {caps.data.items.map((item) => (
                  <li key={item.key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!excluded.includes(item.key)}
                        disabled={pending}
                        onChange={(event) =>
                          setExcluded(
                            event.target.checked ? excluded.filter((key) => key !== item.key) : [...excluded, item.key],
                          )
                        }
                      />
                      {item.key} {item.title}
                    </label>
                  </li>
                ))}
              </ul>
              {excluded.length > 0 && (
                <Button type="button" variant="ghost" onClick={() => setExcluded([])}>
                  {ru ? "Сбросить исключения" : "Clear exclusions"} ({excluded.length})
                </Button>
              )}
              {excluded.length ? (
                <ul>
                  {excluded.map((key) => (
                    <li key={key}>
                      {key}{" "}
                      <Button variant="ghost" onClick={() => setExcluded(excluded.filter((item) => item !== key))}>
                        {ru ? "Вернуть в пакет" : "Reinclude"}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
          {!actionOverride && (
            <>
              <Select
                label={ru ? "Операция пакета" : "Package action"}
                value={kind}
                disabled={pending}
                onChange={(event) => setKind(event.target.value as Kind)}
              >
                {(Object.keys(labels) as Kind[]).map((item) => (
                  <option key={item} value={item} disabled={!caps.data?.allowed[item]}>
                    {labels[item][ru ? 0 : 1]}
                  </option>
                ))}
              </Select>
              {kind === "edit" && caps.data ? (
                <PackageEditFields
                  value={editAction}
                  onChange={setEditAction}
                  groups={caps.data.statusGroups ?? []}
                  typeIds={[...new Set(caps.data.items.map((item) => item.typeId).filter(Boolean))]}
                  rights={caps.data.editRights ?? { edit: true, status: true, assign: true, dates: true }}
                />
              ) : null}
              {kind === "transfer" && (
                <>
                  <Select
                    label={ru ? "Пространство-получатель" : "Destination space"}
                    value={target}
                    disabled={pending}
                    onChange={(event) => {
                      setTarget(event.target.value);
                      setStatusMap({});
                      mappings.reset();
                    }}
                  >
                    <option value="">{ru ? "Выберите пространство" : "Choose a space"}</option>
                    {spaces.data?.items
                      .filter((space) => space.rights.includes("create"))
                      .map((space) => (
                        <option key={space.id} value={space.id}>
                          {space.name}
                        </option>
                      ))}
                  </Select>
                  <Input
                    label={ru ? "Причина переноса" : "Transfer reason"}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  <Button
                    type="button"
                    disabled={!target || pending || mappings.isPending}
                    onClick={() => mappings.mutate()}
                  >
                    {ru ? "Проверить схемы и статусы" : "Review status mappings"}
                  </Button>
                  {mappings.data?.items.map((item) => (
                    <Select
                      key={item.sourceStatusId}
                      label={item.sourceName}
                      value={
                        statusMap[item.sourceStatusId] ??
                        (item.targets.some((target) => target.id === item.sourceStatusId) ? item.sourceStatusId : "")
                      }
                      onChange={(event) => setStatusMap({ ...statusMap, [item.sourceStatusId]: event.target.value })}
                    >
                      <option value="">{ru ? "Явно выберите соответствие" : "Choose an explicit mapping"}</option>
                      {item.targets.map((status) => (
                        <option key={status.id} value={status.id}>
                          {status.name}
                        </option>
                      ))}
                    </Select>
                  ))}
                </>
              )}
              {kind === "merge" && (
                <>
                  <Select
                    label={ru ? "Главная карточка группы" : "Group survivor"}
                    value={master}
                    onChange={(event) => setMaster(event.target.value)}
                  >
                    <option value="">{ru ? "Выберите главную" : "Choose survivor"}</option>
                    {caps.data?.items
                      .filter((item) => !used.has(item.key))
                      .map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.key} {item.title}
                        </option>
                      ))}
                  </Select>
                  <Select
                    multiple
                    label={ru ? "Подтверждённые дубли этой группы" : "Confirmed duplicates in this group"}
                    value={duplicates}
                    onChange={(event) =>
                      setDuplicates(Array.from(event.target.selectedOptions, (option) => option.value))
                    }
                  >
                    {caps.data?.items
                      .filter((item) => !used.has(item.key) && item.key !== master)
                      .map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.key} {item.title}
                        </option>
                      ))}
                  </Select>
                  <Button
                    type="button"
                    disabled={!master || !duplicates.length}
                    onClick={() => {
                      setGroups([...groups, { masterKey: master, duplicateKeys: duplicates }]);
                      setMaster("");
                      setDuplicates([]);
                    }}
                  >
                    {ru ? "Добавить явную группу" : "Add explicit group"}
                  </Button>
                  <ul>
                    {groups.map((group, index) => (
                      <li key={group.masterKey}>
                        {group.masterKey}: {group.duplicateKeys.join(", ")}{" "}
                        <Button
                          variant="ghost"
                          type="button"
                          onClick={() => setGroups(groups.filter((_, i) => i !== index))}
                        >
                          {ru ? "Убрать группу" : "Remove group"}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <label className="checkbox-inline">
                    <input type="checkbox" checked={preserve} onChange={(event) => setPreserve(event.target.checked)} />
                    {ru
                      ? "Сохранить значения главной, описания и чеклисты всех источников, объединить назначения. Полные исходные данные и история сохраняются для восстановления."
                      : "Keep survivor values, preserve all descriptions and checklists, and combine assignments. Original data and histories remain recoverable."}
                  </label>
                </>
              )}
              {kind === "clone" && (
                <>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={cloneChildren}
                      onChange={(event) => setCloneChildren(event.target.checked)}
                    />
                    {ru ? "Клонировать с детьми" : "Clone children"}
                  </label>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={cloneLinks}
                      onChange={(event) => setCloneLinks(event.target.checked)}
                    />
                    {ru ? "Клонировать связи" : "Clone links"}
                  </label>
                </>
              )}
              {kind === "trash" && (
                <Select
                  label={ru ? "Дети удаляемых карточек" : "Children of trashed tickets"}
                  value={trashChildren}
                  onChange={(event) => setTrashChildren(event.target.value as typeof trashChildren)}
                >
                  <option value="keep">
                    {ru ? "Оставить карточки и снять только родительство" : "Keep tickets, detach parent"}
                  </option>
                  <option value="delete">
                    {ru ? "Включить детей в пакет корзины" : "Include children in trash package"}
                  </option>
                  <option value="grandparent">{ru ? "Перенести к родителям выше" : "Relink to grandparents"}</option>
                </Select>
              )}
              {kind === "parents" && (
                <>
                  <Select
                    label={ru ? "Работа с родителями" : "Parent action"}
                    value={parentMode}
                    onChange={(event) => setParentMode(event.target.value as typeof parentMode)}
                  >
                    <option value="add">{ru ? "Добавить" : "Add"}</option>
                    <option value="remove">{ru ? "Снять" : "Remove"}</option>
                    <option value="replace">{ru ? "Заменить всех" : "Replace all"}</option>
                  </Select>
                  <Input
                    label={ru ? "Ключ родителя" : "Parent key"}
                    value={parent}
                    onChange={(event) => setParent(event.target.value)}
                  />
                </>
              )}
            </>
          )}
          <Button
            type="button"
            disabled={
              pending ||
              caps.isFetching ||
              Boolean(caps.error) ||
              !caps.data?.allowed[kind] ||
              (!actionOverride && kind === "transfer" && (!target || !reason.trim())) ||
              (!actionOverride && kind === "merge" && (!groups.length || !preserve))
            }
            onClick={() => preview.mutate(command)}
          >
            {ru ? "Предпросмотр пакета" : "Preview package"}
          </Button>
          {review && review.input === serialized && !applied && (
            <div role="status">
              <p>
                {ru ? "Проверено карточек" : "Tickets reviewed"}: {review.data.count}.{" "}
                {ru ? "Объектов затронутой иерархии" : "Affected hierarchy objects"}: {review.data.affected}.
              </p>
              <ul>
                {review.data.items.map((item) => (
                  <li key={item.key}>
                    {item.key} {item.title} ({ru ? "версия" : "version"} {item.version})
                  </li>
                ))}
              </ul>
              {review.data.changes
                ?.filter((item) => item.fields.length)
                .map((item) => (
                  <details key={item.key}>
                    <summary>
                      {item.key}: {ru ? "было → станет" : "before → after"}
                    </summary>
                    <dl>
                      {item.fields.map((field) => (
                        <div key={field.field}>
                          <dt>{field.field}</dt>
                          <dd>
                            <del>{field.before}</del> → {field.after}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                ))}
              <div className="consolidation-actions__buttons">
                <Button type="button" disabled={pending} onClick={() => confirm.mutate(review.data.id)}>
                  {ru ? "Подтвердить именно этот пакет" : "Confirm this exact package"}
                </Button>
                <Button type="button" variant="ghost" disabled={pending} onClick={() => cancel.mutate(review.data.id)}>
                  {ru ? "Отменить без изменений" : "Cancel without changes"}
                </Button>
              </div>
            </div>
          )}
          {applied && (
            <div role="status">
              <p>
                {ru ? "Пакет выполнен" : "Package applied"}: {applied.keys.length}
              </p>
              {applied.remaining && (
                <>
                  <p>
                    {ru
                      ? "Повторная инвентаризация: исходные пространства сохранены. Схемы, доски, фильтры, права и внешние ссылки требуют явного решения. Удаление подтверждается отдельно в настройках пространства."
                      : "Inventory refreshed: source spaces are retained. Schemes, boards, filters, permissions and external references require explicit decisions. Space deletion is confirmed separately in space settings."}
                  </p>
                  <ul>
                    {applied.remaining.map((item) => (
                      <li key={item.spaceId}>
                        {spaces.data?.items.find((space) => space.id === item.spaceId)?.name ?? item.spaceId}:{" "}
                        {ru ? "осталось карточек" : "remaining tickets"} {item.tickets}, {ru ? "в архиве" : "archived"}{" "}
                        {item.archivedTickets}, {ru ? "в корзине" : "trashed"} {item.trashedTickets}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {applied.keys.map((key) => (
                <Link key={key} to={`/tickets/${key}`}>
                  {key}{" "}
                </Link>
              ))}
              <Button type="button" disabled={pending || undo.isSuccess} onClick={() => undo.mutate(applied.id)}>
                {ru ? "Безопасно отменить пакет" : "Safely undo package"}
              </Button>
            </div>
          )}
          <PackageResult result={packageResult} />
          {outcomeError instanceof ApiError && outcomeError.code === "network" && (
            <p>
              {ru
                ? "Результат не подтверждён. Повторите подтверждение этого же пакета: повтор не выполняет его дважды."
                : "The outcome is unconfirmed. Retry confirmation of this same package; replay does not apply it twice."}
            </p>
          )}

          <Notice
            error={
              caps.error || preview.error || confirm.error || cancel.error || undo.error || mappings.error
                ? explain(caps.error ?? preview.error ?? confirm.error ?? cancel.error ?? undo.error ?? mappings.error)
                : null
            }
            onDismiss={() => {
              preview.reset();
              confirm.reset();
              cancel.reset();
              undo.reset();
              mappings.reset();
            }}
          />
        </div>
      )}
    </details>
  );
}
