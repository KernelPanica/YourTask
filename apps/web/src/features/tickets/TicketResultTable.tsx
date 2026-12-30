import { Fragment, useEffect, useRef, useState } from "react";
import { ShareTicket } from "./ShareTicket";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { InlineEditor } from "./TicketCellEditor";
import { checkTql, printTql, TQL_FIELDS, type TicketSummary } from "@yourtask/contracts";
import { useFields, useMe, useTicketTypes } from "../../api/hooks";
import { Button, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import "./ticket-result-table.css";

type Found = TicketSummary & { spaceId: string };
const CORE = ["key", "title", "type", "status", "priority", "assignees", "updated", "start", "due"] as const;
const DEFAULT_COLUMNS = ["key", "title", "status", "priority", "assignees"];
export function TicketResultTable({
  items,
  selected,
  onToggle,
  query = "",
}: {
  items: Found[];
  selected?: Set<string>;
  onToggle?: ((key: string) => void) | undefined;
  query?: string;
}) {
  const { locale, t } = useI18n(),
    ru = locale === "ru";
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const pendingParams = useRef<URLSearchParams | null>(null);
  useEffect(() => {
    if (pendingParams.current?.toString() === params.toString()) pendingParams.current = null;
  }, [params]);
  const writeParams = (change: (next: URLSearchParams) => void, replace = true) => {
    const next = new URLSearchParams(pendingParams.current ?? params);
    change(next);
    pendingParams.current = next;
    setParams(next, { replace });
  };

  const fields = useFields(),
    types = useTicketTypes(),
    me = useMe();
  const known = [...CORE, ...(fields.data?.items ?? []).map((f) => `field:${f.key}`)];
  const storageKey = `yourtask:table-columns:v1:${me.data?.user.id ?? "anonymous"}`;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    /* URL remains available. */
  }
  const [pendingColumns, setPendingColumns] = useState<{ source: string; value: string[] } | null>(null);
  const requested =
    pendingColumns?.source === params.toString()
      ? pendingColumns.value
      : (params.get("columns") ?? saved ?? DEFAULT_COLUMNS.join(",")).split(",");
  const columns = [...new Set(requested.filter((key) => known.includes(key)))];
  if (!columns.length) columns.push(...DEFAULT_COLUMNS);
  const labels: Record<string, string> = {
    key: ru ? "Ключ" : "Key",
    title: ru ? "Название" : "Title",
    type: ru ? "Тип" : "Type",
    status: ru ? "Статус" : "Status",
    priority: ru ? "Приоритет" : "Priority",
    assignees: ru ? "Исполнители" : "Assignees",
    updated: ru ? "Обновлено" : "Updated",
    start: ru ? "Начало" : "Start date",
    due: ru ? "Срок" : "Due date",
  };
  for (const field of fields.data?.items ?? []) labels[`field:${field.key}`] = field.name;
  const updateColumns = (value: string[]) => {
    setPendingColumns({ source: params.toString(), value });
    writeParams((next) => next.set("columns", value.join(",")));
    try {
      localStorage.setItem(storageKey, value.join(","));
    } catch {
      /* URL remains available. */
    }
  };
  const order = checkTql(query, { customFields: (fields.data?.items ?? []).map((field) => field.key) });
  const sorted = order.ok ? order.query.orderBy[0] : undefined;
  const sort = (field: string) => {
    if (!order.ok) return;
    writeParams(
      (next) =>
        next.set(
          "q",
          printTql({
            ...order.query,
            orderBy: [{ field, dir: sorted?.field === field && sorted.dir === "asc" ? "desc" : "asc" }],
          }),
        ),
      false,
    );
  };
  const [editing, setEditing] = useState<{ key: string; column: string } | null>(null);
  const label = (key: string) => labels[key] ?? key;
  const grouping = ["status", "type", "priority", "assignees"].includes(params.get("group") ?? "")
    ? params.get("group")!
    : "";
  const density = params.get("tableDensity") === "compact" ? "compact" : "comfortable";
  const groups = new Map<string, Found[]>();
  for (const item of items) {
    const group = !grouping
      ? ""
      : item.titleOnly
        ? "—"
        : grouping === "type"
          ? (types.data?.items.find((type) => type.id === item.typeId)?.name ?? "—")
          : grouping === "status"
            ? (item.statusName ?? "—")
            : grouping === "assignees"
              ? item.assignees
                  .map((person) => person.name)
                  .sort()
                  .join(", ") || "—"
              : t(`ticket.priority.${item.priority}` as MessageKey);
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  const rows = [...groups].flatMap(([group, entries]) =>
    entries.map((item, index) => ({ item, group: index ? null : group, count: entries.length })),
  );
  const changePresentation = (key: string, value: string) =>
    writeParams((next) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });

  return (
    <section
      className={`ticket-result-table ticket-result-table--${density}`}
      aria-label={ru ? "Таблица тикетов" : "Ticket table"}
    >
      <div className="form-row">
        <Select
          label={ru ? "Группировать" : "Group by"}
          value={grouping}
          onChange={(event) => changePresentation("group", event.target.value)}
        >
          <option value="">{ru ? "Без группировки" : "No grouping"}</option>
          {["status", "type", "priority", "assignees"].map((key) => (
            <option key={key} value={key}>
              {label(key)}
            </option>
          ))}
        </Select>
        <Select
          label={ru ? "Плотность таблицы" : "Table density"}
          value={density}
          onChange={(event) => changePresentation("tableDensity", event.target.value)}
        >
          <option value="comfortable">{ru ? "Обычная" : "Comfortable"}</option>
          <option value="compact">{ru ? "Компактная" : "Compact"}</option>
        </Select>
      </div>
      <details className="ticket-result-table__settings">
        <summary>{ru ? "Столбцы и порядок" : "Columns and order"}</summary>
        <div className="ticket-result-table__columns">
          {known.map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={columns.includes(key)}
                disabled={columns.length === 1 && columns.includes(key)}
                onChange={(event) =>
                  updateColumns(event.target.checked ? [...columns, key] : columns.filter((item) => item !== key))
                }
              />{" "}
              {label(key)}
            </label>
          ))}
        </div>
        <ol className="ticket-result-table__order">
          {columns.map((key, index) => (
            <li key={key}>
              <span>{label(key)}</span>
              <Button
                type="button"
                variant="ghost"
                disabled={!index}
                aria-label={`${ru ? "Раньше" : "Move earlier"}: ${label(key)}`}
                onClick={() => {
                  const next = [...columns];
                  [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                  updateColumns(next);
                }}
              >
                ↑
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={index === columns.length - 1}
                aria-label={`${ru ? "Позже" : "Move later"}: ${label(key)}`}
                onClick={() => {
                  const next = [...columns];
                  [next[index + 1], next[index]] = [next[index]!, next[index + 1]!];
                  updateColumns(next);
                }}
              >
                ↓
              </Button>
            </li>
          ))}
        </ol>
      </details>
      <div
        className="ticket-result-table__scroll"
        tabIndex={0}
        role="region"
        aria-label={ru ? "Строки таблицы" : "Table rows"}
      >
        <table>
          <thead>
            <tr>
              {onToggle && <th>{ru ? "Выбор" : "Select"}</th>}
              {columns.map((column) => {
                const sortable = Boolean(TQL_FIELDS.find((field) => field.name === column)?.sortable);
                return (
                  <th
                    key={column}
                    scope="col"
                    aria-sort={
                      sorted?.field === column ? (sorted.dir === "asc" ? "ascending" : "descending") : undefined
                    }
                  >
                    {sortable ? (
                      <button type="button" className="link-button" onClick={() => sort(column)}>
                        {label(column)}
                        {sorted?.field === column ? (sorted.dir === "asc" ? " ↑" : " ↓") : ""}
                      </button>
                    ) : (
                      label(column)
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item, group, count }) => (
              <Fragment key={item.id}>
                {group !== null && group !== "" && (
                  <tr className="ticket-result-table__group">
                    <th scope="rowgroup" colSpan={columns.length + (onToggle ? 1 : 0)}>
                      {group} · {count}
                    </th>
                  </tr>
                )}
                <tr data-table-key={item.key}>
                  {onToggle && (
                    <td>
                      {!item.titleOnly && item.permissions?.bulk !== false && (
                        <input
                          type="checkbox"
                          aria-label={t("bulk.select", { key: item.key })}
                          checked={selected?.has(item.key) ?? false}
                          onChange={() => onToggle(item.key)}
                        />
                      )}
                    </td>
                  )}
                  {columns.map((column) => {
                    const permission =
                      column === "assignees"
                        ? "assign"
                        : column === "status"
                          ? "status"
                          : ["start", "due"].includes(column)
                            ? "dates"
                            : "edit";
                    const editable =
                      !item.titleOnly &&
                      (column.startsWith("field:") ||
                        ["title", "priority", "assignees", "status", "start", "due"].includes(column));
                    const columnMasked = column.startsWith("field:") && item.masked?.includes(column.slice(6));
                    const active = editing?.key === item.key && editing.column === column;
                    const value =
                      column === "key" || column === "title" ? (
                        <>
                          <Link state={{ ticketList: location }} to={`/tickets/${item.key}`}>
                            {item[column]}
                          </Link>
                          {!item.titleOnly && (column === "key" || !columns.includes("key")) && (
                            <ShareTicket ticketKey={item.key} />
                          )}
                        </>
                      ) : item.titleOnly ? (
                        "—"
                      ) : column === "status" ? (
                        (item.statusName ?? item.statusId)
                      ) : column === "priority" ? (
                        t(`ticket.priority.${item.priority}` as MessageKey)
                      ) : column === "assignees" ? (
                        item.assignees.map((p) => p.name).join(", ") || "—"
                      ) : column === "type" ? (
                        (types.data?.items.find((type) => type.id === item.typeId)?.name ?? "—")
                      ) : column === "start" ? (
                        (item.startDate ?? "—")
                      ) : column === "due" ? (
                        (item.endDate ?? "—")
                      ) : column === "updated" ? (
                        new Date(item.updatedAt).toLocaleString(locale)
                      ) : (
                        <span>
                          {columnMasked
                            ? "—"
                            : Array.isArray(item.values?.[column.slice(6)])
                              ? (item.values![column.slice(6)] as string[]).join(", ")
                              : String(item.values?.[column.slice(6)] ?? "—")}
                        </span>
                      );
                    return (
                      <td key={column} data-column={column}>
                        {active ? (
                          <InlineEditor ticketKey={item.key} column={column} close={() => setEditing(null)} />
                        ) : (
                          <>
                            {editable &&
                            !columnMasked &&
                            (!item.permissions || item.permissions[permission]) &&
                            column !== "title" ? (
                              <button
                                type="button"
                                className="ticket-cell-value"
                                aria-label={`${ru ? "Изменить" : "Edit"} ${label(column)}: ${item.key}`}
                                onClick={() => setEditing({ key: item.key, column })}
                              >
                                {value}
                              </button>
                            ) : (
                              <span>{value}</span>
                            )}
                            {editable && column === "title" && (
                              <Button
                                type="button"
                                variant="ghost"
                                disabled={
                                  Boolean(columnMasked) || (item.permissions ? !item.permissions[permission] : false)
                                }
                                aria-label={`${ru ? "Изменить" : "Edit"} ${label(column)}: ${item.key}`}
                                onClick={() => setEditing({ key: item.key, column })}
                              >
                                {ru ? "Изменить" : "Edit"}
                              </Button>
                            )}
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
