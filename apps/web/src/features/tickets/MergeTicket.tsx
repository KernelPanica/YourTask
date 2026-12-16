import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { Ticket } from "@yourtask/contracts";
import { api } from "../../api/client";
import { ticketKeys, useSpaces } from "../../api/hooks";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

import { usePendingRequest } from "./pendingRequest";

const mergeable = (ticket: Ticket) =>
  Boolean(
    ticket.permissions.edit &&
      ticket.permissions.status &&
      ticket.permissions.move &&
      !ticket.masked.length &&
      !ticket.archived,
  );

/** Review canonical duplicates before committing one atomic, versioned merge into this ticket. */
export function MergeTicket({ ticket }: { ticket: Ticket }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const spaces = useSpaces();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [validation, setValidation] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const retry = usePendingRequest<{ version: number; duplicates: { key: string; version: number }[] }>(
    `merge:${ticket.key}`,
  );
  const preview = useMutation({
    mutationFn: (keys: string[]) =>
      Promise.all(keys.map((key) => api<Ticket>(`/api/v1/tickets/${encodeURIComponent(key)}`))),
  });
  const duplicates = preview.data ?? [];
  const canonicalKeys = duplicates.map((item) => item.key);
  const distinct = new Set([ticket.key, ...canonicalKeys]).size === duplicates.length + 1;
  const allowed =
    duplicates.length > 0 &&
    distinct &&
    [ticket, ...duplicates].every(
      (item) =>
        mergeable(item) &&
        (duplicates.length === 1 ||
          spaces.data?.items.find((space) => space.id === item.spaceId)?.rights.includes("bulk")),
    );
  const merge = useMutation({
    mutationFn: (recover: boolean) =>
      retry.send<Ticket>(
        `/api/v1/tickets/${encodeURIComponent(ticket.key)}/merge`,
        {
          version: ticket.version,
          duplicates: [...duplicates]
            .sort((a, b) => a.key.localeCompare(b.key))
            .map((item) => ({ key: item.key, version: item.version })),
        },
        recover,
      ),
    onSuccess: async (master) => {
      client.setQueryData(ticketKeys.one(master.key), master);
      setOpen(false);
      setInput("");
      preview.reset();
      setDone(true);
      await client.invalidateQueries();
    },
  });
  if (!mergeable(ticket)) return null;
  const check = (event: FormEvent) => {
    event.preventDefault();
    const keys = [
      ...new Set(
        input
          .split(/[,\s]+/)
          .map((key) => key.trim().toUpperCase())
          .filter(Boolean),
      ),
    ];
    merge.reset();
    setDone(false);
    if (!keys.length || keys.length > 200 || keys.includes(ticket.key)) {
      setValidation(t("merge.invalid"));
      preview.reset();
      return;
    }
    setValidation(null);
    preview.mutate(keys);
  };
  return (
    <div className="form-stack">
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("merge.title")}
      </Button>
      {retry.pending ? (
        <div className="form-stack">
          <p className="ui-field__hint">
            {t("merge.pending", { keys: retry.pending.duplicates.map((item) => item.key).join(", ") })}
          </p>
          <Button variant="secondary" loading={merge.isPending} onClick={() => merge.mutate(true)}>
            {t("merge.recover")}
          </Button>
        </div>
      ) : null}
      {open ? (
        <div
          className="form-stack"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !merge.isPending) setOpen(false);
          }}
        >
          <p className="ui-field__hint">{t("merge.hint", { key: ticket.key })}</p>
          <form className="form-stack" onSubmit={check}>
            <div className="ui-field">
              <label className="ui-field__label" htmlFor={id}>
                {t("merge.keys")}
              </label>
              <textarea
                id={id}
                className="ui-input"
                rows={3}
                maxLength={8200}
                required
                disabled={preview.isPending || merge.isPending}
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  preview.reset();
                  merge.reset();
                  setValidation(null);
                }}
              />
            </div>
            <Button
              variant="secondary"
              type="submit"
              loading={preview.isPending}
              disabled={!input.trim() || merge.isPending}
            >
              {t("merge.review")}
            </Button>
          </form>
          {duplicates.length ? (
            <div className="form-stack">
              <ul className="relation-list">
                {duplicates.map((item, index) => (
                  <li key={`${item.key}-${index}`}>
                    <Link to={`/tickets/${item.key}`}>{item.key}</Link> {item.title}
                  </li>
                ))}
              </ul>
              {!allowed ? (
                <p className="ui-field__error" role="alert">
                  {t(distinct ? "merge.unavailable" : "merge.invalid")}
                </p>
              ) : null}
              <Button
                variant="danger"
                disabled={!allowed || !retry.ready}
                loading={merge.isPending}
                onClick={() => {
                  if (allowed) merge.mutate(false);
                }}
              >
                {t("merge.apply", { count: duplicates.length, key: ticket.key })}
              </Button>
            </div>
          ) : null}
          <Notice
            error={
              validation ?? (preview.error ? errorText(preview.error) : merge.error ? errorText(merge.error) : null)
            }
            onDismiss={() => {
              setValidation(null);
              preview.reset();
              merge.reset();
            }}
          />
        </div>
      ) : null}
      {!open && merge.error ? <Notice error={errorText(merge.error)} onDismiss={() => merge.reset()} /> : null}
      {done ? <Notice message={t("merge.done", { key: ticket.key })} onDismiss={() => setDone(false)} /> : null}
    </div>
  );
}
