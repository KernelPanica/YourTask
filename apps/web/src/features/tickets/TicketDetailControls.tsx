import { useId, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import type { PickerOption } from "../../components/CheckboxPicker";

/** Keep optional sections available without making an empty ticket a stack of forms. */
export function EmptyTicketSection({ empty, label, children }: { empty: boolean; label: string; children: ReactNode }) {
  if (!empty) return <>{children}</>;
  return (
    <details className="ticket-empty-section">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

/** Native disclosure provides Enter/Space support; closed editors do not participate in form validation. */
export function TicketProperty({
  label,
  value,
  editable,
  children,
}: {
  label: string;
  value: string;
  editable: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const content = (
    <>
      <span className="ticket-property__label">{label}</span>
      <span
        className={`ticket-property__value ${["—", "…", "— никто —", "— nobody —"].includes(value) ? "ticket-property__value--empty" : ""}`}
      >
        {value}
      </span>
    </>
  );
  if (!editable) return <div className="ticket-property ticket-property--readonly">{content}</div>;
  return (
    <details className="ticket-property" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{content}</summary>
      {open ? <div className="ticket-property__editor">{children}</div> : null}
    </details>
  );
}

export function TicketPeoplePicker({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: PickerOption[];
  value: string[];
  onChange(value: string[]): void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLocaleLowerCase();
  const visible = options.filter((person) =>
    `${person.label} ${person.hint ?? ""}`.toLocaleLowerCase().includes(needle),
  );
  const names = value.map((personId) => options.find((person) => person.id === personId)?.label ?? "…").join(", ");
  return (
    <TicketProperty editable={!disabled} label={label} value={names || t("ticket.nobody")}>
      <input
        aria-label={`${label}: ${t("common.filter")}`}
        className="ui-input"
        onChange={(event) => setFilter(event.target.value)}
        placeholder={t("common.filter")}
        type="search"
        value={filter}
      />
      <ul className="ticket-people-options" aria-label={label}>
        {visible.map((person) => (
          <li key={person.id}>
            <label htmlFor={`${id}-${person.id}`}>
              <input
                id={`${id}-${person.id}`}
                type="checkbox"
                checked={value.includes(person.id)}
                onChange={(event) =>
                  onChange(event.target.checked ? [...value, person.id] : value.filter((item) => item !== person.id))
                }
              />
              <span>
                {person.label}
                {person.hint ? <small>{person.hint}</small> : null}
              </span>
            </label>
          </li>
        ))}
        {!visible.length ? <li className="ui-field__hint">{t("common.nothingFound")}</li> : null}
      </ul>
    </TicketProperty>
  );
}
