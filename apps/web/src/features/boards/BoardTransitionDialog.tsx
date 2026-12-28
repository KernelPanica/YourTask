import { useState } from "react";
import type { BoardCard, TicketTransition } from "@yourtask/contracts";
import { useFields, useMe, useScheme, useTicket } from "../../api/hooks";
import { Button, Dialog } from "../../components/ui";
import { useI18n } from "../../i18n";
import { requirementEditor, transitionRequirementText } from "../tickets/transitionRequirements";
import { TransitionDraft } from "../tickets/TransitionDraft";
import type { Choice } from "./board-screen-types";

export function BoardTransitionDialog({
  card,
  choice,
  pending,
  onClose,
  onSubmit,
  blockers,
}: {
  card: BoardCard;
  choice: Choice;
  pending: boolean;
  blockers?: string[] | undefined;
  onClose(): void;
  onSubmit(card: BoardCard, changes: TicketTransition["changes"]): void;
}) {
  const { t, locale } = useI18n();
  const ticket = useTicket(card.key);
  const me = useMe();
  const fields = useFields();
  const scheme = useScheme(ticket.data?.typeId ?? "", ticket.data?.spaceId ?? null);
  const [draft, setDraft] = useState<NonNullable<TicketTransition["changes"]>>({});
  const [version] = useState(card.version);
  const target = scheme.data?.statuses.find((status) => status.id === choice.status.id);
  // The board notice is behind the dialog. Keep non-editable blockers and their context in the dialog.
  const reasonFields = [...new Set(blockers)];
  const editors = ticket.data && reasonFields.map((field) => requirementEditor(field, ticket.data!, me.data?.user.id));
  const anchor = editors?.includes("comments") ? "#new-comment" : editors?.includes("relations") ? "#relations" : "";
  return (
    <Dialog
      open
      title={`${card.key} → ${choice.status.name}`}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && ticket.data && target) onSubmit({ ...card, version }, draft);
        }}
      >
        {ticket.data && reasonFields.length > 0 ? (
          <div className="ticket-blocked" role="alert">
            <ul>
              {reasonFields.map((field) => (
                <li key={field}>
                  {transitionRequirementText(
                    field,
                    "",
                    t,
                    (key) => fields.data?.items.find((item) => item.key === key)?.name ?? key,
                    ticket.data,
                  )}
                </li>
              ))}
            </ul>
            <a
              className="link-action"
              href={`/tickets/${encodeURIComponent(card.key)}${anchor}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {anchor === "#new-comment"
                ? locale === "ru"
                  ? "Написать комментарий"
                  : "Write a comment"
                : t("board.openTicket")}
            </a>
          </div>
        ) : null}
        {ticket.data && target ? (
          <TransitionDraft
            ticket={ticket.data}
            target={target}
            fields={fields.data?.items ?? []}
            draft={draft}
            onChange={setDraft}
            blockers={blockers}
            disabled={pending}
          />
        ) : null}
        {ticket.isError || scheme.isError ? (
          <p role="alert">
            {locale === "ru"
              ? "Не удалось загрузить требования перехода. Закройте окно и повторите."
              : "Could not load transition requirements. Close and retry."}
          </p>
        ) : null}
        <div className="ticket-type-actions">
          <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={pending} disabled={!ticket.data || !target}>
            {t("ticket.move")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
