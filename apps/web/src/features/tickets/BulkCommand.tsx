import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  PRIORITIES,
  atomicPackageResult,
  type ConsolidationPackageResult,
  type BulkEditInput,
} from "@yourtask/contracts";
import { PackageResult } from "../consolidation/PackageResult";
import { api, ApiError } from "../../api/client";
import { useMe, usePeople, useVocabulary } from "../../api/hooks";
import { Button, Input } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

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
const path = "/api/v1/tickets/bulk";
export function BulkCommand({
  keys,
  done,
}: {
  keys: string[];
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
  const ready = preview.variables === body && preview.data?.ready === true;
  const available = rows?.filter((row): row is Extract<Item, { version: number }> => "version" in row) ?? [];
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
  const busy = apply.isPending || preview.isPending;
  function togglePreview() {
    if (busy || !patch || selectedKeys.length > 50 || !selectedKeys.length) return;
    apply.reset();
    if (rows) preview.reset();
    else preview.mutate(body);
  }
  return (
    <section className="form-stack bulk-command">
      <p>
        {ru ? "Выбрано" : "Selected"}: {selectedKeys.length}/{keys.length}
      </p>
      {excluded.length > 0 && (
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
      )}
      <Input
        label={ru ? "Команда" : "Command"}
        value={line}
        maxLength={400}
        placeholder={example}
        disabled={busy}
        onChange={(e) => {
          setLine(e.target.value);
          preview.reset();
          apply.reset();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat) togglePreview();
          }
        }}
      />
      <small>
        {ru
          ? 'Например, приоритет high исполнитель я статус "В работе". Для снятия назначения — исполнитель никто.'
          : 'Try priority high assignee me status "In Progress". Use assignee none to unassign.'}
      </small>
      {selectedKeys.length > 50 ? (
        <p role="alert">{ru ? "Выберите до 50 карточек" : "Select up to 50 issues"}</p>
      ) : line && !patch ? (
        <p role="status">
          {ru
            ? "Проверьте поля и значения. Для однофамильцев укажите @логин."
            : "Check the command. Use @login for ambiguous names."}
        </p>
      ) : null}
      <div>
        <Button
          disabled={!patch || busy || selectedKeys.length > 50 || !selectedKeys.length}
          loading={preview.isPending}
          variant={rows ? "primary" : "secondary"}
          aria-pressed={Boolean(rows)}
          onClick={togglePreview}
        >
          {ru ? "Предпросмотр" : "Preview"}
        </Button>
      </div>
      {rows && (
        <>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{ru ? "Карточка" : "Issue"}</th>
                  <th>{ru ? "Изменения" : "Changes"}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td>{row.key}</td>
                    <td>
                      {"error" in row ? (
                        <>
                          {t(("error." + row.error) as MessageKey)}{" "}
                          <Button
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
                        </>
                      ) : (
                        <>
                          {patch?.priority && (
                            <div>
                              {t("bulk.priority")} · {priority(row.before.priority)} → {priority(row.after.priority)}
                            </div>
                          )}
                          {patch?.assigneeIds && (
                            <div>
                              {t("bulk.assignee")} · {row.before.assignees.join(", ") || "—"} →{" "}
                              {row.after.assignees.join(", ") || "—"}
                            </div>
                          )}
                          {patch?.status && (
                            <div>
                              {t("bulk.status")} · {row.before.status} → {row.after.status}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <small>
            {ru
              ? "Условия схемы и лимиты проверяются повторно при сохранении всей группы."
              : "Workflow rules and limits are checked again for the entire batch."}
          </small>
          {preview.data?.error && <p role="alert">{t(("error." + preview.data.error) as MessageKey)}</p>}
          {!ready && (
            <p role="status">
              {ru
                ? "Исправьте или явно исключите проблемные карточки и повторите предпросмотр."
                : "Fix or explicitly exclude blocked issues, then preview again."}
            </p>
          )}
          <div>
            <Button
              disabled={!ready || !available.length || busy}
              loading={apply.isPending}
              onClick={() => apply.mutate()}
            >
              {ru ? "Применить пакет" : "Apply batch"} ({selectedKeys.length})
            </Button>
          </div>
        </>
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
