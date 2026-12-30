import { useState } from "react";
import type { Ticket } from "@yourtask/contracts";
import { ApiError } from "../../api/client";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { transitionRequirementText } from "./transitionRequirements";

/** Both the ticket and the command palette submit a reason, never a successful outcome. */
export function CloseWithoutCompletion({
  ticket,
  destination,
  pending,
  error,
  reset,
  fieldName,
  submit,
}: {
  ticket: Ticket;
  destination: string;
  pending: boolean;
  error: unknown;
  reset: () => void;
  fieldName: (key: string) => string;
  submit: (reason: string) => void;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [reason, setReason] = useState("");
  const blockers = error instanceof ApiError && error.code === "transition_blocked" ? error.problem?.errors : null;
  return (
    <form
      className="form-stack close-unfinished"
      aria-label={t("ticket.cancel")}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && reason.trim()) submit(reason.trim());
      }}
    >
      <p className="ui-field__hint">{t("ticket.cancelHint", { name: destination })}</p>
      <Input
        label={t("ticket.cancelReason")}
        required
        maxLength={1000}
        disabled={pending}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="close-unfinished__reasons">
        {(["obsolete", "duplicate", "cancelled"] as const).map((key) => {
          const text = t(`ticket.cancelPreset.${key}`);
          return (
            <Button
              key={key}
              type="button"
              variant="secondary"
              disabled={pending}
              aria-pressed={reason === text}
              onClick={() => setReason(text)}
            >
              {text}
            </Button>
          );
        })}
      </div>
      {error ? (
        <Notice
          error={
            blockers?.length
              ? blockers
                  .map(({ field, message }) => transitionRequirementText(field, message, t, fieldName, ticket))
                  .join(" · ")
              : errorText(error)
          }
          onDismiss={reset}
        />
      ) : null}
      <Button type="submit" variant="danger" disabled={pending || !reason.trim()} loading={pending}>
        {t("ticket.cancelConfirm")}
      </Button>
    </form>
  );
}
