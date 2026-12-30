import { ConsolidationActions } from "../consolidation/ConsolidationActions";
import { PackageResult } from "../consolidation/PackageResult";
import { BulkUndo } from "./BulkUndo";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type {
  ConsolidationPackageResult,
  ConsolidationCommand,
  BulkEditInput,
  FieldValue,
  Right,
  Ticket,
} from "@yourtask/contracts";
import { api } from "../../api/client";
import { ticketKeys, useFields, usePeople, useTicketTypes, useVocabulary } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { Check } from "@phosphor-icons/react";
import { ButtonMenu } from "../../components/ui/ButtonMenu";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { ValueEditor } from "../setup/fieldValues";
import { useTrashFlow } from "../trash/Trash";

import { BulkCommand } from "./BulkCommand";
import { usePendingRequest } from "./pendingRequest";

export function useBulkSelection(keys: string[]) {
  // Keep each ticket in the normal cache: growing or reordering a selection
  // must not reload the tickets already selected. Normal ticket invalidation
  // (including role/grant changes) refreshes these observers too.
  const queries = useQueries({
    queries: [...new Set(keys)].map((key) => ({
      queryKey: ticketKeys.one(key),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<Ticket>(`/api/v1/tickets/${encodeURIComponent(key)}`, { signal }),
      staleTime: 30_000,
      retry: false,
    })),
  });
  const loaded = queries.length === keys.length && queries.every((query) => query.isSuccess);
  const refreshing = queries.some((query) => query.isFetching);
  const items = queries.flatMap((query) => (query.data ? [query.data] : []));
  const tickets = { data: items, error: queries.find((query) => query.error)?.error };
  // Keep the command draft mounted across background refreshes, but suspend actions
  // until the refreshed ticket permissions have been checked.
  const hasBulk = loaded && items.length > 0 && items.every((item) => item.permissions.bulk);
  const can = (right: Right) =>
    hasBulk &&
    !refreshing &&
    (right === "bulk" || items.every((item) => Boolean(item.permissions[right as keyof Ticket["permissions"]])));
  return { tickets, items, can, hasBulk, refreshing };
}

/** Shared atomic edits for board/tree selections. Full tickets supply exact action permissions. */
export function BulkActions({
  keys,
  onClear,
  parent = false,
  query,
  selectionOverride,
}: {
  keys: string[];
  onClear(): void;
  parent?: boolean;
  query?: string | undefined;
  selectionOverride?: ConsolidationCommand["selection"] | undefined;
}) {
  const { t, locale } = useI18n();
  const [report, setReport] = useState("");
  const [packageReport, setPackageReport] = useState<ConsolidationPackageResult>();
  useEffect(() => {
    if (keys.length) setPackageReport(undefined);
  }, [JSON.stringify(keys)]);
  const [undoOperationId, setUndoOperationId] = useState<string>();
  const errorText = useErrorText();
  const client = useQueryClient();
  const fields = useFields();
  const types = useTicketTypes();
  const people = usePeople();
  const vocabulary = useVocabulary();
  const trash = useTrashFlow();
  const [action, setAction] = useState("status");
  const [reviewAction, setReviewAction] = useState<ConsolidationCommand["action"]>();
  const [value, setValue] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [tags, setTags] = useState("");
  const [fieldId, setFieldId] = useState("");
  const [fieldValue, setFieldValue] = useState<FieldValue>(null);
  const [children, setChildren] = useState(false);
  const [links, setLinks] = useState(false);
  const [copies, setCopies] = useState<Ticket[]>([]);
  const cloneRetry = usePendingRequest<{
    tickets: { key: string; version: number }[];
    children: boolean;
    links: boolean;
  }>(`bulk-clone:${JSON.stringify([...keys].sort())}`);
  const { tickets, items, can, hasBulk, refreshing } = useBulkSelection(keys);
  useEffect(
    () => setReviewAction(undefined),
    [
      action,
      value,
      fieldId,
      JSON.stringify(fieldValue),
      children,
      links,
      startDate,
      endDate,
      tags,
      JSON.stringify(keys),
    ],
  );
  const right =
    action === "dates"
      ? "dates"
      : action === "status"
        ? "status"
        : action === "assignee"
          ? "assign"
          : action === "parent"
            ? "move"
            : "edit";
  const availableFields = (fields.data?.items ?? []).filter((item) =>
    items.every(
      (ticket) =>
        !ticket.masked.includes(item.key) &&
        Boolean(types.data?.items.find((type) => type.id === ticket.typeId)?.fieldIds.includes(item.id)),
    ),
  );
  const field = availableFields.find((item) => item.id === fieldId);
  const cloneAllowed =
    can("create") && can("edit") && items.length <= 200 && items.every((item) => !item.masked.length);
  const valid =
    can(right) &&
    (action === "clone"
      ? cloneAllowed
      : action === "field"
        ? Boolean(field)
        : action === "dates"
          ? Boolean(startDate || endDate)
          : action === "tags" || action === "parent" || Boolean(value));
  const mutation = useMutation({
    mutationFn: async (recover: boolean) => {
      if (action === "clone" || recover) {
        const body = {
          tickets: [...items]
            .sort((a, b) => a.key.localeCompare(b.key))
            .map((item) => ({ key: item.key, version: item.version })),
          children,
          links,
        };
        const result = await cloneRetry.send<{ items: Ticket[] }>("/api/v1/tickets/bulk/clone", body, recover);
        setCopies(result.items);
        return result;
      }
      if (action === "parent")
        return api("/api/v1/tickets/move", {
          method: "POST",
          body: JSON.stringify({ keys, toParentKey: value.trim().toUpperCase() || null }),
        });
      const body: BulkEditInput = { keys, versions: Object.fromEntries(items.map((item) => [item.key, item.version])) };
      if (action === "status") body.status = value;
      if (action === "priority") body.priority = value as NonNullable<BulkEditInput["priority"]>;
      if (action === "assignee") body.assigneeIds = value === "none" ? [] : [value];
      if (action === "field" && field) body.values = { [field.key]: fieldValue };
      return api("/api/v1/tickets/bulk", { method: "POST", body: JSON.stringify(body) });
    },
    onSuccess: async () => {
      onClear();
      await client.invalidateQueries();
    },
  });
  const cloneReport = copies.length ? (
    <div className="form-stack">
      <Notice message={t("bulk.cloned", { count: copies.length })} onDismiss={() => setCopies([])} />
      <ul className="relation-list">
        {copies.map((copy) => (
          <li key={copy.key}>
            <Link to={`/tickets/${copy.key}`}>{copy.key}</Link> {copy.title}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
  const undoReport = undoOperationId ? (
    <BulkUndo
      key={undoOperationId}
      operationId={undoOperationId}
      onResult={setPackageReport}
      dismissed={() => {
        setUndoOperationId(undefined);
        setPackageReport(undefined);
      }}
    />
  ) : null;
  if (!keys.length)
    return (
      <>
        <ConsolidationActions
          keys={keys}
          query={query}
          selectionOverride={selectionOverride}
          initialAction="edit"
          onComplete={onClear}
        />
        <PackageResult result={packageReport} />
        {undoReport}
        {cloneReport}
        {report && <Notice message={report} onDismiss={() => setReport("")} />}
      </>
    );
  const actions = [
    { value: "command", label: locale === "ru" ? "Команда" : "Command" },
    { value: "status", label: t("bulk.status") },
    { value: "priority", label: t("bulk.priority") },
    { value: "assignee", label: t("bulk.assignee") },
    { value: "field", label: t("ticket.fields") },
    { value: "dates", label: locale === "ru" ? "Даты начала и окончания" : "Start and end dates" },
    { value: "tags", label: locale === "ru" ? "Заменить метки" : "Replace tags" },
    { value: "clone", label: t("clone.title") },
    ...(parent ? [{ value: "parent", label: t("bulk.parent") }] : []),
  ];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    if (action === "clone") setReviewAction({ kind: "clone", children, links });
    else if (action === "parent")
      setReviewAction({ kind: "parents", mode: "replace", parentKey: value.trim().toUpperCase() || null });
    else {
      const patch: Omit<BulkEditInput, "keys" | "versions"> = {};
      if (action === "status") patch.status = value;
      if (action === "priority") patch.priority = value as BulkEditInput["priority"] & string;
      if (action === "assignee") patch.assigneeIds = value === "none" ? [] : [value];
      if (action === "field" && field) patch.values = { [field.key]: fieldValue };
      setReviewAction({
        kind: "edit",
        patch,
        ...(action === "dates"
          ? { dates: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } }
          : {}),
        ...(action === "tags"
          ? {
              tags: [
                ...new Set(
                  tags
                    .split(",")
                    .map((tag) => tag.trim())
                    .filter(Boolean),
                ),
              ],
            }
          : {}),
      });
    }
  };
  return (
    <div className="form-stack">
      <PackageResult result={packageReport} />
      {undoReport}
      {cloneRetry.pending ? (
        <Button variant="secondary" loading={mutation.isPending} onClick={() => mutation.mutate(true)}>
          {t("bulk.recoverClone")}
        </Button>
      ) : null}
      <form aria-label={t("bulk.title")} className="bulk-bar" onSubmit={submit}>
        <strong>{t("bulk.selected", { count: keys.length })}</strong>
        <ButtonMenu
          title={t("bulk.action")}
          label={t("bulk.action") + " · " + actions.find((option) => option.value === action)?.label}
          disabled={mutation.isPending}
        >
          {(close) =>
            actions.map((option) => (
              <button
                type="button"
                className="button-menu__item"
                key={option.value}
                aria-pressed={option.value === action}
                onClick={() => {
                  if (option.value !== action) {
                    setAction(option.value);
                    setValue("");
                    mutation.reset();
                  }
                  close();
                }}
              >
                {option.label}
                {option.value === action && <Check size={17} aria-hidden />}
              </button>
            ))
          }
        </ButtonMenu>
        {action !== "command" && (
          <>
            {action === "clone" ? (
              <>
                <label className="bulk-bar__all">
                  <input
                    type="checkbox"
                    checked={children}
                    disabled={mutation.isPending}
                    onChange={(event) => setChildren(event.target.checked)}
                  />
                  {t("clone.children")}
                </label>
                <label className="bulk-bar__all">
                  <input
                    type="checkbox"
                    checked={links}
                    disabled={mutation.isPending}
                    onChange={(event) => setLinks(event.target.checked)}
                  />
                  {t("clone.links")}
                </label>
              </>
            ) : action === "parent" ? (
              <Input
                label={t("bulk.parent")}
                hint={t("bulk.parentHint")}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                maxLength={40}
              />
            ) : action === "dates" ? (
              <>
                <Input
                  type="date"
                  label={locale === "ru" ? "Начало (пусто — без изменения)" : "Start (blank keeps current value)"}
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
                <Input
                  type="date"
                  label={locale === "ru" ? "Окончание (пусто — без изменения)" : "End (blank keeps current value)"}
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </>
            ) : action === "tags" ? (
              <Input
                label={
                  locale === "ru" ? "Метки через запятую, пусто — снять все" : "Comma-separated tags; blank clears all"
                }
                value={tags}
                onChange={(event) => setTags(event.target.value)}
              />
            ) : action === "field" ? (
              <>
                <Select
                  label={t("ticket.fields")}
                  value={fieldId}
                  onChange={(event) => {
                    setFieldId(event.target.value);
                    setFieldValue(null);
                  }}
                  required
                >
                  <option value="">—</option>
                  {availableFields.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                {field ? <ValueEditor field={field} value={fieldValue} onChange={setFieldValue} /> : null}
              </>
            ) : (
              <Select
                className="bulk-bar__target"
                label={t(
                  action === "status" ? "bulk.status" : action === "priority" ? "bulk.priority" : "bulk.assignee",
                )}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                required
              >
                <option value="">{t("access.choose")}</option>
                {action === "status" ? (
                  (vocabulary.data?.values.status ?? []).map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.label}
                    </option>
                  ))
                ) : action === "priority" ? (
                  ["highest", "high", "normal", "low", "lowest"].map((item) => (
                    <option key={item} value={item}>
                      {t(`ticket.priority.${item}` as MessageKey)}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="none">{t("board.noAssignee")}</option>
                    {(people.data?.items ?? []).map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </>
                )}
              </Select>
            )}
            <Button
              type="submit"
              disabled={!valid || (action === "clone" && !cloneRetry.ready)}
              loading={mutation.isPending}
            >
              {t(action === "clone" ? "bulk.clone" : "bulk.apply", { count: keys.length })}
            </Button>
          </>
        )}
        {can("trash") ? (
          <Button variant="danger" loading={trash.busy} onClick={() => trash.start(keys, onClear)}>
            {t("trash.toTrash")}
          </Button>
        ) : null}
        <Button variant="ghost" onClick={onClear}>
          {t("tree.clear")}
        </Button>
      </form>
      {action === "command" && hasBulk && (
        <BulkCommand
          key={JSON.stringify([...keys].sort())}
          keys={keys}
          tickets={items}
          refreshing={refreshing}
          done={(updated, operationId, result) => {
            setPackageReport(result);
            setUndoOperationId(operationId);
            setReport(
              (locale === "ru" ? "Изменены карточки " : "Updated issues ") +
                updated.join(", ") +
                (locale === "ru"
                  ? ". После изменения полей карточки могут перестать подходить под текущий фильтр."
                  : ". Updated fields may no longer match the current filter."),
            );
            onClear();
          }}
        />
      )}
      <ConsolidationActions
        key={JSON.stringify(reviewAction ?? null)}
        keys={keys}
        query={query}
        actionOverride={reviewAction}
        selectionOverride={selectionOverride}
        onComplete={onClear}
      />
      <Notice
        error={
          tickets.error
            ? errorText(tickets.error)
            : mutation.error
              ? errorText(mutation.error)
              : trash.error
                ? errorText(trash.error)
                : null
        }
        onDismiss={() => {
          mutation.reset();
          trash.reset();
        }}
      />
      {trash.dialog}
      {cloneReport}
    </div>
  );
}
