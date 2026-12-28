import { useId, useRef, useState } from "react";
import { Paperclip } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isDocumentUrl, type Ticket, type TicketField } from "@yourtask/contracts";
import { useI18n } from "../../i18n";
import { attachmentKeys, ticketKeys, useAddWebLink } from "../../api/hooks";
import { uploadFile } from "../../api/upload";
import { Button } from "../../components/ui";
import { useErrorText } from "../directory/shared";
import { WikiDocumentPicker } from "./WikiDocumentPicker";

/** A document belongs to the ticket. Leaving the status form does not discard an uploaded file. */
export function DocumentSlot({ ticket, field }: { ticket: Ticket; field: TicketField }) {
  const ru = useI18n().locale === "ru";
  const client = useQueryClient();
  const errorText = useErrorText();
  const [url, setUrl] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const invalidHint = useId();
  const invalid = Boolean(url.trim()) && !isDocumentUrl(url.trim());
  const link = useAddWebLink(ticket.key);
  const upload = useMutation({
    mutationFn: (file: File) => uploadFile(ticket.key, file, undefined, undefined, { purpose: field.key }),
    retry: false,
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: attachmentKeys.list(ticket.key) }),
        client.invalidateQueries({ queryKey: ticketKeys.one(ticket.key) }),
        client.invalidateQueries({ queryKey: ticketKeys.history(ticket.key) }),
      ]),
  });
  const busy = link.isPending || upload.isPending;
  const attach = (url: string) => link.mutate({ url: url.trim(), purpose: field.key }, { onSuccess: () => setUrl("") });
  return (
    <fieldset className="document-slot" disabled={busy || !ticket.permissions.edit}>
      <legend>{field.name}</legend>
      <div className="document-inline-url">
        <input
          className="ui-input"
          type="url"
          aria-label={ru ? "Ссылка на документ" : "Document link"}
          aria-invalid={invalid}
          aria-describedby={invalid ? invalidHint : undefined}
          placeholder="https://"
          value={url}
          maxLength={2000}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="button" disabled={!url.trim() || invalid} onClick={() => attach(url)} variant="secondary">
          {ru ? "Прикрепить" : "Attach"}
        </Button>
      </div>
      {invalid && (
        <span className="ui-field__hint" role="alert" id={invalidHint}>
          {ru
            ? "Укажите полный адрес http:// или https:// без логина и пароля."
            : "Use a full http:// or https:// address without a username or password."}
        </span>
      )}
      <div className="document-source-actions">
        {ticket.permissions.attach && (
          <>
            <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()}>
              <Paperclip aria-hidden="true" size={16} />
              {ru ? "Файл" : "File"}
            </Button>
            <input
              aria-label={ru ? "Прикрепить файл к карточке" : "Attach a file to this ticket"}
              hidden
              type="file"
              ref={fileInput}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) upload.mutate(file);
                e.target.value = "";
              }}
            />
          </>
        )}
        <WikiDocumentPicker ticketKey={ticket.key} busy={busy} choose={attach} />
      </div>
      {busy && <span role="status">{ru ? "Сохраняем вложение…" : "Saving attachment…"}</span>}
      {(link.isError || upload.isError) && <span role="alert">{errorText(link.error ?? upload.error)}</span>}
    </fieldset>
  );
}
