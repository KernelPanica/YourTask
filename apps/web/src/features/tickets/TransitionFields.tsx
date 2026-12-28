import { useState } from "react";
import type { FieldValue, Ticket, TicketField } from "@yourtask/contracts";
import { useUpdateTicket } from "../../api/hooks";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { ValueEditor } from "../setup/fieldValues";
import type { OnError } from "./ticket-editor-types";

/** Uses the ordinary field validator and version boundary; saving never changes status. */
export function TransitionField({ ticket, field, onError }: { ticket: Ticket; field: TicketField; onError: OnError }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const update = useUpdateTicket(ticket.key);
  const [base] = useState(ticket);
  const [value, setValue] = useState<FieldValue>(ticket.values[field.key] ?? null);
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (update.isPending || !ticket.permissions.edit) return;
        update.mutate({ version: base.version, values: { [field.key]: value } }, { onError: onError(base) });
      }}
    >
      <fieldset className="plain-fieldset" disabled={update.isPending || !ticket.permissions.edit}>
        <ValueEditor field={field} value={value} onChange={setValue} />
      </fieldset>
      {update.isError ? <Notice error={errorText(update.error)} onDismiss={update.reset} /> : null}
      <Button type="submit" loading={update.isPending} disabled={!ticket.permissions.edit}>
        {t("ticket.save")}
      </Button>
    </form>
  );
}
