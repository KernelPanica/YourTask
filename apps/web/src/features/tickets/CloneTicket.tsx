import { CreateRecordForm } from "@yourworkspace/ui";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { Space, Ticket } from "@yourtask/contracts";
import { usePendingRequest } from "./pendingRequest";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

export function CloneTicket({ ticket }: { ticket: Ticket; space?: Space | undefined }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState(false);
  const [links, setLinks] = useState(false);
  const retry = usePendingRequest<{ version: number; children: boolean; links: boolean }>(`clone:${ticket.key}`);
  const clone = useMutation({
    mutationFn: (recover: boolean) =>
      retry.send<Ticket>(
        `/api/v1/tickets/${encodeURIComponent(ticket.key)}/clone`,
        { version: ticket.version, children: children && Boolean(ticket.permissions.bulk), links },
        recover,
      ),
    onSuccess: async (copy) => {
      await client.invalidateQueries();
      navigate(`/tickets/${copy.key}`);
    },
  });
  if (!ticket.permissions.create || !ticket.permissions.edit || ticket.masked.length) return null;
  return (
    <div className="form-stack">
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("clone.title")}
      </Button>
      {retry.pending ? (
        <Button variant="secondary" loading={clone.isPending} onClick={() => clone.mutate(true)}>
          {t("clone.recover")}
        </Button>
      ) : null}
      {!open && clone.error ? <Notice error={errorText(clone.error)} onDismiss={() => clone.reset()} /> : null}
      {open ? (
        <CreateRecordForm
          label={t("clone.title")}
          className="form-stack"
          pending={clone.isPending}
          onSubmit={(event) => {
            event.preventDefault();
            if (!clone.isPending) clone.mutate(false);
          }}
          actions={
            <Button type="submit" loading={clone.isPending} disabled={!retry.ready}>
              {t("clone.create")}
            </Button>
          }
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        >
          {ticket.permissions.bulk ? (
            <label className="bulk-bar__all">
              <input
                type="checkbox"
                checked={children}
                disabled={clone.isPending}
                onChange={(event) => setChildren(event.target.checked)}
              />
              {t("clone.children")}
            </label>
          ) : null}
          <label className="bulk-bar__all">
            <input
              type="checkbox"
              checked={links}
              disabled={clone.isPending}
              onChange={(event) => setLinks(event.target.checked)}
            />
            {t("clone.links")}
          </label>
          <Notice error={clone.error ? errorText(clone.error) : null} onDismiss={() => clone.reset()} />
        </CreateRecordForm>
      ) : null}
    </div>
  );
}
