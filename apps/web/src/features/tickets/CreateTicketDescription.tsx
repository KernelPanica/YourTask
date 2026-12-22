import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { TicketMarkdownEditor } from "./TicketMarkdownEditor";
import "./create-description.css";
import "./ticket-detail.css";

export const DESCRIPTION_LIMIT = 100_000;

export function CreateTicketDescription({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const tooLong = value.length > DESCRIPTION_LIMIT;
  const panel = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const label = t("ticket.description");
  const collapse = locale === "ru" ? "Свернуть" : "Collapse";

  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
  }, [open]);

  return (
    <div className="create-description" ref={panel}>
      <button
        ref={toggle}
        type="button"
        className="create-description__toggle"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => {
          if (open) toggle.current?.focus();
          setOpen(!open);
        }}
      >
        <span className="create-description__header">
          <span className="ui-field__label">{label}</span>
          <span>{open ? collapse : "Markdown"}</span>
        </span>
        {!open && (
          <span className="create-description__preview" aria-hidden="true">
            {value || (locale === "ru" ? "Контекст и ожидаемый результат" : "Context and expected result")}
          </span>
        )}
      </button>
      <div id={id} hidden={!open}>
        {open && (
          <TicketMarkdownEditor
            compact
            label={label}
            scopeKey={id}
            value={value}
            baseline=""
            readOnly={disabled}
            onChange={onChange}
          />
        )}
      </div>
      {tooLong && (
        <span role="alert">
          {locale === "ru"
            ? "В описании допускается до 100 000 символов."
            : "Descriptions can contain up to 100,000 characters."}
        </span>
      )}
    </div>
  );
}
