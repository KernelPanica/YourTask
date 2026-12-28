import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useLinkTypes } from "../../api/hooks";
import { Button, Dialog, Input, Select } from "../../components/ui";
import { Notice, useErrorText } from "../directory/shared";
import { useI18n } from "../../i18n";
import { ErrorState, Loading } from "../../app/states";

export function BulkEpicLink({ keys, onComplete }: { keys: string[]; onComplete: () => void }) {
  const { locale } = useI18n(),
    client = useQueryClient(),
    text = useErrorText();
  const c = (ru: string, en: string) => (locale === "ru" ? ru : en);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending || !selection) return;
    const data = new FormData(e.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await api<{ changed: string[]; unchanged: number }>("/api/v1/tickets/bulk-epic-links", {
        method: "POST",
        body: JSON.stringify({
          keys: selection,
          epicKey: String(data.get("epicKey")).trim().toUpperCase(),
          typeId: data.get("typeId"),
          action: data.get("action"),
        }),
      });
      setMessage(
        c(
          "Изменено " +
            result.changed.length +
            " из " +
            selection.length +
            ". Остальные связи уже соответствовали выбору.",
          "Changed " + result.changed.length + " of " + selection.length + ". Other links already matched.",
        ),
      );
      onComplete();
      setSelection(null);
      await client.invalidateQueries();
    } catch (cause) {
      setError(text(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      {keys.length ? (
        <div className="bulk-link-action">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setSelection([...keys]);
              setError("");
              setMessage("");
            }}
          >
            {c("Связи с эпиком", "Epic links")} · {keys.length}
          </Button>
        </div>
      ) : null}
      {message ? <Notice message={message} onDismiss={() => setMessage("")} /> : null}
      {selection ? (
        <Dialog
          open
          onClose={() => {
            if (!pending) setSelection(null);
          }}
          title={c("Связи с эпиком", "Epic links")}
        >
          <form onSubmit={(e) => void submit(e)} className="bulk-epic-form">
            <p>
              {selection.slice(0, 6).join(", ")}
              {selection.length > 6 ? c(" и ещё ", " and ") + (selection.length - 6) : ""}
            </p>
            <Input label={c("Ключ эпика", "Epic key")} name="epicKey" required maxLength={128} />
            <ConnectionType />
            <Select label={c("Действие", "Action")} name="action">
              <option value="add">{c("Добавить связи", "Add links")}</option>
              <option value="remove">{c("Убрать связи", "Remove links")}</option>
            </Select>
            <p>
              {c(
                "Выбранные карточки ссылаются на эпик. Их родитель и статус сохранятся.",
                "The selected tickets point to the Epic. Parents and statuses stay the same.",
              )}
            </p>
            {error ? <p role="alert">{error}</p> : null}
            <div>
              <Button type="button" variant="secondary" disabled={pending} onClick={() => setSelection(null)}>
                {c("Отмена", "Cancel")}
              </Button>
              <Button type="submit" loading={pending}>
                {c("Применить", "Apply")} · {selection.length}
              </Button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
function ConnectionType() {
  const types = useLinkTypes();
  const { locale } = useI18n();
  if (types.isError) return <ErrorState error={types.error} onRetry={() => void types.refetch()} />;
  if (!types.data) return <Loading />;
  return (
    <Select required name="typeId" label={locale === "ru" ? "Тип связи" : "Link type"} defaultValue="">
      <option value="" disabled>
        {locale === "ru" ? "Выберите связь" : "Choose a link"}
      </option>
      {types.data.items.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </Select>
  );
}
