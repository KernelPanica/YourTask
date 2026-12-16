import { useEffect, useState } from "react";
import {
  useProcessHints,
  useSaveProcessHint,
  useDeleteProcessHint,
  type ProcessHint,
  type ProcessTarget,
} from "../../api/process-hints";
import { Loading, ErrorState } from "../../app/states";
import { Button, Card, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { PageHeader, Notice, useErrorText } from "../directory/shared";
import "../onboarding/process-hints.css";

export function ProcessHintsPage() {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const hints = useProcessHints();

  const [kind, setKind] = useState<ProcessTarget["kind"]>("type");
  const [targetId, setTargetId] = useState("");
  const options = hints.data?.targets.filter((t) => t.kind === kind) ?? [];
  const selected = options.find((t) => t.targetId === targetId) ?? options[0];
  const current = hints.data?.items.find((h) => h.kind === selected?.kind && h.targetId === selected?.targetId);
  return (
    <section className="page" data-testid="process-hints-settings">
      <PageHeader
        title={ru ? "Как у нас" : "How we work"}
        description={
          ru
            ? "Объясните процесс команды рядом с типами, статусами и полями. Эти подсказки видят все участники; личное отключение обучения их не скрывает."
            : "Explain your team’s process beside types, statuses and fields. Everyone can read these notes; personal onboarding preferences do not hide them."
        }
      />
      {hints.isPending ? <Loading /> : null}
      {hints.isError ? <ErrorState error={hints.error} /> : null}
      {hints.data ? (
        <Card>
          <div className="form-stack">
            <label className="ui-field">
              {ru ? "Категория" : "Category"}
              <select
                className="ui-select"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as ProcessTarget["kind"]);
                  setTargetId("");
                }}
              >
                <option value="type">{ru ? "Тип" : "Type"}</option>
                <option value="status">{ru ? "Статус" : "Status"}</option>
                <option value="field">{ru ? "Поле" : "Field"}</option>
              </select>
            </label>
            <label className="ui-field">
              {ru ? "Для чего" : "Target"}
              <select
                className="ui-select"
                value={selected?.targetId ?? ""}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {options.map((t) => (
                  <option key={t.targetId} value={t.targetId}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <HintForm
                key={`${selected.kind}:${selected.targetId}`}
                target={selected}
                current={current}
                canEdit={Boolean(selected.canEdit)}
              />
            ) : (
              <p>{ru ? "Пока нет доступных элементов." : "No available targets yet."}</p>
            )}
          </div>
        </Card>
      ) : null}
    </section>
  );
}
function HintForm({
  target,
  current,
  canEdit,
}: {
  target: ProcessTarget;
  current: ProcessHint | undefined;
  canEdit: boolean;
}) {
  const { locale, t } = useI18n();
  const ru = locale === "ru";
  const [textRu, setTextRu] = useState(current?.textRu ?? "");
  const [textEn, setTextEn] = useState(current?.textEn ?? "");
  const [url, setUrl] = useState(current?.regulationUrl ?? "");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setTextRu(current?.textRu ?? "");
    setTextEn(current?.textEn ?? "");
    setUrl(current?.regulationUrl ?? "");
  }, [current?.textRu, current?.textEn, current?.regulationUrl]);
  const save = useSaveProcessHint();
  const remove = useDeleteProcessHint();
  const errorText = useErrorText();
  const error = save.error || remove.error;
  return (
    <form
      className="form-stack process-hint-form"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ ...target, textRu, textEn, regulationUrl: url || null }, { onSuccess: () => setSaved(true) });
      }}
      onChange={() => setSaved(false)}
    >
      <Notice
        error={error ? errorText(error) : null}
        message={saved ? t("common.saved") : null}
        onDismiss={() => {
          save.reset();
          remove.reset();
          setSaved(false);
        }}
      />
      <fieldset className="plain-fieldset form-stack" disabled={!canEdit || save.isPending || remove.isPending}>
        <label className="ui-field">
          {ru ? "Текст на русском" : "Russian text"}
          <textarea className="ui-input" maxLength={4000} value={textRu} onChange={(e) => setTextRu(e.target.value)} />
        </label>
        <label className="ui-field">
          {ru ? "Текст на английском" : "English text"}
          <textarea className="ui-input" maxLength={4000} value={textEn} onChange={(e) => setTextEn(e.target.value)} />
        </label>
        <Input
          label={ru ? "Ссылка на регламент в YourWiki (необязательно)" : "YourWiki process document URL (optional)"}
          maxLength={2048}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p className="ui-field__hint">
          {ru
            ? "Достаточно одного языка. Если перевод ещё не добавлен, показывается доступный текст."
            : "One language is enough. Until translated, the available text is shown."}
        </p>
        {canEdit ? (
          <div className="page-actions">
            <Button type="submit" disabled={!textRu.trim() && !textEn.trim()} loading={save.isPending}>
              {t("common.save")}
            </Button>
            {current ? (
              <Button variant="secondary" loading={remove.isPending} onClick={() => remove.mutate(target)}>
                {ru ? "Удалить подсказку" : "Remove guidance"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </fieldset>
    </form>
  );
}
