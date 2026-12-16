import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, type BulkEditInput } from "@yourtask/contracts";
import { api } from "../../api/client";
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
export function BulkCommand({ keys, done }: { keys: string[]; done: (updated: string[]) => void }) {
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
  const body = JSON.stringify({ keys, ...patch });
  const preview = useMutation({
    mutationFn: (payload: string) => api<{ items: Item[] }>(path + "/preview", { method: "POST", body: payload }),
  });
  const rows = preview.variables === body ? preview.data?.items : undefined;
  const available = rows?.filter((row): row is Extract<Item, { version: number }> => "version" in row) ?? [];
  const apply = useMutation({
    mutationFn: async () => {
      const selected = available.map((r) => r.key);
      await api(path, {
        method: "POST",
        body: JSON.stringify({
          keys: selected,
          versions: Object.fromEntries(available.map((r) => [r.key, r.version])),
          ...patch,
        }),
      });
      return selected;
    },
    onSuccess: async (selected) => {
      done(selected);
      await client.invalidateQueries();
    },
    onError: () => preview.reset(),
  });
  const example = ru ? "приоритет высокий исполнитель я" : "priority high assignee me";
  const busy = apply.isPending || preview.isPending;
  function togglePreview() {
    if (busy || !patch || keys.length > 50) return;
    apply.reset();
    if (rows) preview.reset();
    else preview.mutate(body);
  }
  return (
    <section className="form-stack bulk-command">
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
      {keys.length > 50 ? (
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
          disabled={!patch || busy || keys.length > 50}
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
                        t(("error." + row.error) as MessageKey)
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
          <div>
            <Button disabled={!available.length || busy} loading={apply.isPending} onClick={() => apply.mutate()}>
              {ru ? "Применить к доступным" : "Apply to eligible"} ({available.length}/{keys.length})
            </Button>
          </div>
        </>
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
