import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeSlash } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  PRIORITIES,
  atomicPackageResult,
  type ConsolidationPackageResult,
  type BulkEditInput,
  type Ticket,
} from "@yourtask/contracts";
import { PackageResult } from "../consolidation/PackageResult";
import { api, ApiError } from "../../api/client";
import { useMe, usePeople, useVocabulary } from "../../api/hooks";
import { Button, Input } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import "./bulk-command.css";

type Patch = Pick<BulkEditInput, "priority" | "status" | "assigneeIds">;
type Values = { priority: string; status: string; assignees: string[] };
type Item = { key: string; error: string } | { key: string; version: number; before: Values; after: Values };
const fields = new Map([
  ["priority", "priority"],
  ["приоритет", "priority"],
  ["assignee", "assignee"],
  ["исполнитель", "assignee"],
  ["status", "status"],
  ["статус", "status"],
]);
export function parseCommand(
  line: string,
  me: string,
  people: { id: string; name: string; catalog?: { username?: string | null } | null }[],
  statuses: { name: string; label: string }[],
  priorityLabel: (p: string) => string,
): Patch | null {
  const parts = line.trim().match(/"[^"]+"|[^"\s]+/gu);
  if (!parts || parts.length % 2 || parts.join(" ") !== line.trim().replace(/\s+/gu, " ")) return null;
  const result: Patch = {};
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i += 2) {
    const field = fields.get(parts[i]!.toLowerCase());
    if (!field || seen.has(field)) return null;
    seen.add(field);
    const arg = parts[i + 1]!.replace(/^"|"$/g, "").trim();
    const value = arg.toLowerCase();
    if (!value) return null;
    if (field === "priority") {
      const priority =
        PRIORITIES.find((p) => p === value || priorityLabel(p).toLowerCase() === value) ||
        (value === "major" ? "high" : undefined);
      if (!priority) return null;
      result.priority = priority;
    } else if (field === "status") {
      result.status = statuses.find((s) => [s.name, s.label].some((n) => n.toLowerCase() === value))?.name ?? arg;
    } else if (["none", "никто"].includes(value)) result.assigneeIds = [];
    else if (["me", "я", "мне"].includes(value) && me) result.assigneeIds = [me];
    else {
      const matches = people.filter(
        (p) => p.name.toLowerCase() === value || p.catalog?.username?.toLowerCase() === value.replace(/^@/, ""),
      );
      if (matches.length !== 1) return null;
      result.assigneeIds = [matches[0]!.id];
    }
  }
  return result;
}
function differences(
  row: Extract<Item, { version: number }>,
  ticket: Ticket | undefined,
  patch: Patch,
  priority: (value: string) => string,
) {
  const { before, after } = row;
  const changes = [];
  if (before.status !== after.status)
    changes.push({ field: "bulk.status", from: before.status, to: after.status } as const);
  if (before.priority !== after.priority)
    changes.push({ field: "bulk.priority", from: priority(before.priority), to: priority(after.priority) } as const);
  // Preview values contain display names. Two people can have the same name.
  const current = ticket?.version === row.version ? ticket.people?.assignees : undefined;
  const sameNames =
    before.assignees.length === after.assignees.length &&
    before.assignees.every((name, i) => name === after.assignees[i]);
  if (!sameNames || (patch.assigneeIds?.length && current?.[0] && current[0].id !== patch.assigneeIds[0])) {
    changes.push({
      field: "bulk.assignee",
      from: before.assignees.join(", ") || "—",
      to: after.assignees.join(", ") || "—",
    } as const);
  }
  return changes;
}
const path = "/api/v1/tickets/bulk";
export function BulkCommand({
  keys,
  tickets,
  refreshing,
  done,
}: {
  keys: string[];
  tickets: Ticket[];
  refreshing: boolean;
  done: (updated: string[], undoOperationId?: string, result?: ConsolidationPackageResult) => void;
}) {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const me = useMe(),
    people = usePeople(),
    vocab = useVocabulary();
  const errorText = useErrorText(),
    client = useQueryClient();
  const [line, setLine] = useState("");
  const command = useRef<HTMLElement>(null);
  const reviewId = useId();
  const priority = (p: string) => t(("ticket.priority." + p) as MessageKey);
  const patch = parseCommand(
    line,
    me.data?.user.id ?? "",
    people.data?.items ?? [],
    vocab.data?.values.status ?? [],
    priority,
  );
  const [excluded, setExcluded] = useState<string[]>([]);
  const selectedKeys = keys.filter((key) => !excluded.includes(key));
  const body = JSON.stringify({ keys: selectedKeys, ...patch });
  const requestId = useMemo(() => crypto.randomUUID(), [body]);
  const preview = useMutation({
    mutationFn: (payload: string) =>
      api<{ items: Item[]; ready: boolean; error?: string }>(path + "/preview", { method: "POST", body: payload }),
  });
  const rows = preview.variables === body ? preview.data?.items : undefined;
  useLayoutEffect(() => {
    const panel = command.current;
    if (!panel || (!rows && !preview.error)) return;
    const rect = panel.getBoundingClientRect();
    const header = Number.parseFloat(getComputedStyle(panel).scrollMarginBlockStart) || 0;
    if (rect.bottom > window.innerHeight || rect.top < header)
      panel.scrollIntoView?.({ block: "start", inline: "nearest" });
  }, [rows, preview.error]);
  const available = rows?.filter((row): row is Extract<Item, { version: number }> => "version" in row) ?? [];
  const ready =
    preview.data?.ready === true &&
    available.length === selectedKeys.length &&
    selectedKeys.every((key) => available.some((row) => row.key === key));
  const results = rows?.map((row) => {
    const ticket = tickets.find((item) => item.key === row.key);
    return {
      row,
      title: ticket?.title,
      changes: "version" in row ? differences(row, ticket, patch ?? {}, priority) : [],
    };
  });
  const changed = results?.filter((item) => item.changes.length).length ?? 0;
  const apply = useMutation({
    mutationFn: async () => {
      const selected = available.map((r) => r.key);
      const result = await api<{
        undoAvailable?: boolean;
        operationId?: string;
        packageResult?: ConsolidationPackageResult;
      }>(path, {
        method: "POST",
        body: JSON.stringify({
          keys: selected,
          requestId,
          versions: Object.fromEntries(available.map((r) => [r.key, r.version])),
          ...patch,
        }),
      });
      return {
        selected,
        operationId: result.undoAvailable ? result.operationId : undefined,
        packageResult: {
          ...(result.packageResult ?? atomicPackageResult({ phase: "confirm", outcome: "applied", keys: selected })),
          excludedKeys: [...excluded],
        },
      };
    },
    onSuccess: async ({ selected, operationId, packageResult }) => {
      done(selected, operationId, packageResult);
      await client.invalidateQueries();
    },
    onError: (error) => {
      // An ambiguous network/5xx outcome retains the exact reviewed versions/id for replay.
      if (error instanceof ApiError && error.code !== "network" && error.status < 500) preview.reset();
    },
  });
  const example = ru ? "приоритет высокий исполнитель я" : "priority high assignee me";
  const busy = apply.isPending || preview.isPending || refreshing;
  function togglePreview() {
    if (busy || !patch || selectedKeys.length > 50 || !selectedKeys.length) return;
    apply.reset();
    if (rows) preview.reset();
    else preview.mutate(body);
  }
  const previewLabel = ru ? "Предпросмотр" : "Preview";
  return (
    <section className="bulk-command" ref={command}>
      {excluded.length > 0 && (
        <div className="bulk-command__excluded">
          <span>
            {ru ? "Выбрано" : "Selected"}: {selectedKeys.length}/{keys.length}
          </span>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setExcluded([]);
              preview.reset();
              apply.reset();
            }}
          >
            {ru ? "Вернуть исключённые" : "Restore excluded"} ({excluded.length})
          </Button>
        </div>
      )}
      <div className="bulk-command__entry">
        <Input
          label={ru ? "Команда" : "Command"}
          value={line}
          maxLength={400}
          placeholder={example}
          disabled={preview.isPending || apply.isPending}
          onChange={(e) => {
            setLine(e.target.value);
            preview.reset();
            apply.reset();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!e.repeat) togglePreview();
            }
          }}
        />
        <Button
          type="button"
          disabled={!patch || busy || selectedKeys.length > 50 || !selectedKeys.length}
          loading={preview.isPending}
          variant={rows ? "primary" : "secondary"}
          aria-pressed={Boolean(rows)}
          aria-expanded={Boolean(rows)}
          aria-controls={rows ? reviewId : undefined}
          title={rows ? (ru ? "Скрыть предпросмотр" : "Hide preview") : previewLabel}
          onClick={togglePreview}
        >
          {rows ? <EyeSlash aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
          {previewLabel}
        </Button>
      </div>
      {selectedKeys.length > 50 ? (
        <p role="alert">{ru ? "Выберите до 50 карточек" : "Select up to 50 issues"}</p>
      ) : line && !patch ? (
        <p role="status">
          {ru
            ? "Проверьте поля и значения. Для однофамильцев укажите @логин."
            : "Check the command. Use @login for ambiguous names."}
        </p>
      ) : (
        !rows &&
        !preview.error && (
          <small>
            {ru
              ? 'Например, приоритет высокий исполнитель я статус "В работе". Для снятия назначения — исполнитель никто.'
              : 'Try priority high assignee me status "In Progress". Use assignee none to unassign.'}
          </small>
        )
      )}
      {results && (
        <div
          id={reviewId}
          className="bulk-command__review"
          role="region"
          aria-label={ru ? "Результат команды" : "Command preview"}
        >
          <div className="bulk-command__summary">
            <div role="status">
              <strong>
                {!ready
                  ? ru
                    ? "Команда заблокирована"
                    : "Command blocked"
                  : changed
                    ? ru
                      ? `Изменятся ${changed} из ${selectedKeys.length}`
                      : `${changed} of ${selectedKeys.length} will change`
                    : ru
                      ? "Нет изменений"
                      : "No changes"}
              </strong>
              <span>
                {!ready
                  ? ru
                    ? "Проверьте условия или исключите карточки с ошибкой."
                    : "Check the requirements or exclude blocked issues."
                  : changed
                    ? ru
                      ? "Изменения ещё не применены."
                      : "Nothing has been applied yet."
                    : ru
                      ? "У всех выбранных карточек уже стоят эти значения."
                      : "All selected issues already have these values."}
              </span>
            </div>
            <Button
              type="button"
              disabled={!ready || !changed || busy}
              loading={apply.isPending}
              onClick={() => apply.mutate()}
            >
              {ru ? "Применить пакет" : "Apply batch"} ({selectedKeys.length})
            </Button>
          </div>
          {preview.data?.error && <p role="alert">{t(("error." + preview.data.error) as MessageKey)}</p>}
          <div className="bulk-command__rows">
            <table aria-label={ru ? "Изменения по карточкам" : "Changes by issue"}>
              <tbody>
                {results.map(({ row, title, changes }) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {row.key}
                      {title && <span>{title}</span>}
                    </th>
                    <td>
                      {"error" in row ? (
                        <div className="bulk-command__blocked">
                          <span>{t(("error." + row.error) as MessageKey)}</span>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => {
                              setExcluded((current) => [...current, row.key]);
                              preview.reset();
                              apply.reset();
                            }}
                          >
                            {ru ? "Исключить" : "Exclude"} {row.key}
                          </Button>
                        </div>
                      ) : changes.length ? (
                        <dl>
                          {changes.map(({ field, from, to }) => (
                            <div key={field}>
                              <dt>{t(field)}</dt>
                              <dd>
                                {from === to ? (
                                  ru ? (
                                    "Другой сотрудник"
                                  ) : (
                                    "Different person"
                                  )
                                ) : (
                                  <>
                                    <span>{from}</span> →{" "}
                                  </>
                                )}
                                <strong>{from === to ? " · " + to : to}</strong>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <span>{ru ? "Без изменений" : "Unchanged"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <PackageResult
        result={
          apply.error instanceof ApiError && apply.error.problem?.packageResult
            ? { ...apply.error.problem.packageResult, excludedKeys: [...excluded] }
            : undefined
        }
      />
      {apply.error instanceof ApiError && apply.error.code === "network" && (
        <p>
          {ru
            ? "Результат не подтверждён. Повторите применение этого же проверенного пакета."
            : "The outcome is unconfirmed. Retry this same reviewed batch."}
        </p>
      )}
      <Notice
        error={preview.error ? errorText(preview.error) : apply.error ? errorText(apply.error) : null}
        onDismiss={() => {
          preview.reset();
          apply.reset();
        }}
      />
    </section>
  );
}
