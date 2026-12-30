import "./ticket-facade.css";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PRIORITIES, type Priority, type Ticket, type TicketPatch } from "@yourtask/contracts";
import { ApiError } from "../../api/client";
import { useUpdateTicket } from "../../api/hooks";
import type { PickerOption } from "../../components/CheckboxPicker";
import { Button } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { WipExceptionDialog } from "../boards/WipExceptionDialog";
import { useErrorText } from "../directory/shared";
import type { OnError } from "./ticket-editor-types";

export function EmptyTicketSection({ empty, label, children }: { empty: boolean; label: string; children: ReactNode }) {
  if (!empty) return <>{children}</>;
  return (
    <details className="ticket-empty-section">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

interface PropertyEditor<T> {
  ticket: Ticket;
  label: string;
  initial: T;
  patch(value: T): Omit<TicketPatch, "version" | "wipOverride">;
  validate?(value: T): string | undefined;
  onError?: OnError;
  children(value: T, change: (value: T) => void, choose: (value: T) => void): ReactNode;
}

/** One field, one revision. A background refetch must not rebase a draft onto another user's edit. */
export function InlineTicketEditor<T>({
  ticket,
  label,
  initial,
  patch,
  validate,
  onError,
  children,
  close,
  surface = "card",
}: PropertyEditor<T> & { close(restoreFocus: boolean): void; surface?: "table" | "dialog" | "card" }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const update = useUpdateTicket(ticket.key);
  const form = useRef<HTMLFormElement>(null);
  const [base, setBase] = useState({ ticket, initial });
  const [draft, setDraft] = useState(initial);
  const [exception, setException] = useState(false);
  const submitting = useRef(false);
  const cancelled = useRef(false);
  const warning = validate?.(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(base.initial);
  const invalidVersion = update.error instanceof ApiError && update.error.code === "version_conflict";
  useLayoutEffect(() => {
    const target = form.current?.querySelector<HTMLElement>(
      '[data-primary-focus],input:not([type="hidden"]):not(:disabled),textarea:not(:disabled),select:not(:disabled),[aria-pressed=true]',
    );
    target?.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement && target.type === "text") target.select();
  }, []);
  const cancel = () => {
    if (submitting.current) return;
    cancelled.current = true;
    close(true);
  };
  function commit(value: T, restoreFocus: boolean, reason?: string) {
    if (
      submitting.current ||
      cancelled.current ||
      invalidVersion ||
      validate?.(value) ||
      !form.current?.checkValidity()
    )
      return;
    if (JSON.stringify(value) === JSON.stringify(base.initial)) {
      close(restoreFocus);
      return;
    }
    submitting.current = true;
    setException(false);
    update.mutate(
      {
        ...patch(value),
        version: base.ticket.version,
        ...(reason ? { wipOverride: { reason } } : {}),
      },
      {
        onSuccess: () => close(restoreFocus),
        onError: (error) => {
          if (error instanceof ApiError && error.code === "wip_blocked" && error.problem?.wip?.canOverride) {
            setException(true);
          } else onError?.(base.ticket)(error);
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  }
  const change = (value: T) => {
    if (submitting.current) return;
    if (!invalidVersion) update.reset();
    setDraft(value);
  };
  return (
    <>
      <form
        ref={form}
        aria-label={`${t("ticket.edit")} · ${label}`}
        aria-busy={update.isPending}
        className="ticket-property__editor"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          commit(draft, true);
        }}
        onBlur={(event) => {
          if (
            surface !== "card" ||
            exception ||
            (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) ||
            update.isError
          )
            return;
          commit(draft, false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <fieldset disabled={update.isPending} className="plain-fieldset ticket-inline-fields">
          {children(draft, change, (value) => {
            change(value);
            commit(value, true);
          })}
        </fieldset>
        {warning || (update.isError && !exception) ? (
          <span role="alert" className="ticket-field-error">
            {warning ?? errorText(update.error)}
          </span>
        ) : null}
        {invalidVersion && ticket.version !== base.ticket.version && (
          <Button
            variant="secondary"
            type="button"
            onClick={() => {
              setBase({ ticket, initial });
              update.reset();
            }}
          >
            {t("ticket.useLatest")}
          </Button>
        )}
        {changed || update.isError || surface === "table" ? (
          <div className="ticket-field-actions">
            {(changed || update.isError) && (
              <Button type="submit" size="sm" disabled={Boolean(warning) || invalidVersion} loading={update.isPending}>
                {t("ticket.save")}
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" disabled={update.isPending} onClick={cancel}>
              {t("common.cancel")}
            </Button>
          </div>
        ) : null}
      </form>
      {exception ? (
        <WipExceptionDialog onClose={() => setException(false)} onConfirm={(reason) => commit(draft, true, reason)} />
      ) : null}
    </>
  );
}

export function TicketProperty<T>({
  value,
  editable,
  ...editor
}: PropertyEditor<T> & { value: string; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement>(null);
  const content = (
    <>
      <span className="ticket-property__label">{editor.label}</span>
      <span
        className={`ticket-property__value ${["—", "…", "— никто —", "— nobody —"].includes(value) ? "ticket-property__value--empty" : ""}`}
      >
        {value}
      </span>
    </>
  );
  if (!editable) return <div className="ticket-property ticket-property--readonly">{content}</div>;
  return (
    <details className="ticket-property" open={open}>
      <summary
        ref={trigger}
        onClick={(event) => {
          event.preventDefault();
          if (!open) setOpen(true);
        }}
      >
        {content}
      </summary>
      {open && (
        <InlineTicketEditor
          {...editor}
          close={(restore) => {
            setOpen(false);
            if (restore) trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </details>
  );
}

export function PriorityChoices({ value, choose }: { value: Priority; choose(value: Priority): void }) {
  const { t } = useI18n();
  return (
    <div className="ticket-priority-choices" role="group" aria-label={t("ticket.priority")}>
      {PRIORITIES.map((priority) => (
        <button key={priority} type="button" aria-pressed={priority === value} onClick={() => choose(priority)}>
          {t(`ticket.priority.${priority}` as MessageKey)}
        </button>
      ))}
    </div>
  );
}

/** Selected names and active directory search share one keyboard-accessible field. */
export function TicketPeopleInput({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: (PickerOption & { inactive?: boolean })[];
  value: string[];
  onChange(ids: string[]): void;
}) {
  const { t, locale } = useI18n();
  const listId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState(0);
  const needle = filter.trim().toLocaleLowerCase();
  const choices = options.filter(
    (person) =>
      !person.inactive &&
      !value.includes(person.id) &&
      `${person.label} ${person.hint ?? ""}`.toLocaleLowerCase().includes(needle),
  );
  const index = Math.max(0, Math.min(cursor, choices.length - 1));
  const more = choices.length > 12;
  const shown = choices.slice(0, 12);
  const change = (next: string[]) => {
    search.current?.focus();
    onChange(next);
    setFilter("");
    setCursor(0);
  };
  const add = (id: string) => change([...value, id]);
  return (
    <div className="ticket-people-input">
      <div className="ticket-people-selected">
        {value.map((id) => {
          const name = options.find((person) => person.id === id)?.label ?? "…";
          return (
            <span key={id} className="ticket-person-chip">
              <span>{name}</span>
              <button
                type="button"
                aria-label={`${t("common.delete")}: ${name}`}
                onClick={() => change(value.filter((entry) => entry !== id))}
              >
                ×
              </button>
            </span>
          );
        })}
        <input
          type="search"
          autoComplete="off"
          ref={search}
          aria-label={`${label}: ${t("common.filter")}`}
          placeholder={locale === "ru" ? "Имя, логин или почта" : "Name, login or email"}
          aria-controls={listId}
          aria-activedescendant={shown[index] ? `${listId}-${index}` : undefined}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if ((event.key === "ArrowUp" || event.key === "ArrowDown") && shown.length) {
              event.preventDefault();
              const next = (index + (event.key === "ArrowUp" ? -1 : 1) + shown.length) % shown.length;
              setCursor(next);
              document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: "nearest" });
            } else if (event.key === "Enter" && (needle || cursor > 0) && shown[index]) {
              event.preventDefault();
              add(shown[index].id);
            } else if (event.key === "Backspace" && !filter && value.length) {
              change(value.slice(0, -1));
            }
          }}
        />
      </div>
      <div className="ticket-people-options" id={listId} role="listbox" aria-label={label}>
        {shown.map((person, i) => (
          <button
            key={person.id}
            type="button"
            role="option"
            aria-selected={i === index}
            tabIndex={-1}
            id={`${listId}-${i}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => add(person.id)}
          >
            <span>{person.label}</span>
            {person.hint && <small>{person.hint}</small>}
          </button>
        ))}
        {!shown.length && <span className="ui-field__hint">{t("common.nothingFound")}</span>}
        {more && (
          <span className="ui-field__hint">
            {locale === "ru" ? "Уточните поиск, чтобы увидеть остальных" : "Refine the search for more people"}
          </span>
        )}
      </div>
    </div>
  );
}
