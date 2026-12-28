import type {
  IssuedProductSource,
  ProductOverview,
  ProductSummary,
  Space,
  ProgressSourceKind,
  ProductStage,
} from "@yourtask/contracts";
import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../api/client";
import { Button, Dialog, Input, Select } from "../../components/ui";
import { useErrorText } from "../directory/shared";
import { base, productUrl, saveProductChange, useCopy, useRefreshProducts } from "./products";

export type ProductFormMode = "new" | "edit" | "entry" | "stage" | "source";
function StageField({ stages, initial }: { stages: ProductStage[]; initial: string }) {
  const c = useCopy();
  if (!stages.length) return null;
  return (
    <Select label={c("Этап", "Stage")} name="stageId" defaultValue={initial}>
      <option value="">{c("Весь продукт", "Entire product")}</option>
      {stages.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </Select>
  );
}
function Connection({ issued, close }: { issued: IssuedProductSource; close: () => void }) {
  const c = useCopy();
  const [result, setResult] = useState("");
  const kind = issued.source.kind;
  const sample =
    kind === "sale"
      ? { paymentId: "p-001", amount: "12.50" }
      : kind === "git"
        ? { head_commit: { id: "commit-001", message: c("Исправлена вёрстка", "Layout fix") } }
        : {
            eventId: "update-001",
            text: c("Обновление", "Update"),
            ...(issued.source.mode === "note" ? {} : { value: "42" }),
          };
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setResult(c("Скопировано", "Copied"));
    } catch {
      setResult(c("Скопируйте выделенный текст вручную", "Select and copy the text manually"));
    }
  }
  return (
    <div className="progress-form">
      <p>
        {c(
          "Сохраните ключ сейчас. После закрытия окна его можно только отозвать.",
          "Save the key now. Once you close this window it can only be revoked.",
        )}
      </p>
      {(
        [
          [c("Адрес для POST", "POST endpoint"), issued.endpoint],
          [c("Заголовок Authorization", "Authorization header"), "Bearer " + issued.secret],
        ] as const
      ).map(([label, value]) => (
        <div key={label} className="progress-secret">
          <Input label={label} readOnly value={value} onFocus={(e) => e.target.select()} />
          <Button type="button" variant="secondary" onClick={() => void copy(value)}>
            {c("Копировать", "Copy")}
          </Button>
        </div>
      ))}
      <p role="status">{result}</p>
      <div>
        {c("Тело запроса в JSON", "JSON body")}
        <pre>{JSON.stringify(sample, null, 2)}</pre>
      </div>
      <p>
        {c(
          "Каждому событию нужен уникальный ID. При повторной отправке сохраняйте его. Время можно передать в ISO 8601 с часовым поясом.",
          "Keep each event ID unique and reuse it for retries. Timestamps accept ISO 8601 with a time zone.",
        )}
      </p>
      <div className="progress-actions">
        <Button type="button" onClick={close}>
          {c("Готово", "Done")}
        </Button>
      </div>
    </div>
  );
}

export function ProductForm({
  mode,
  initialProduct,
  spaces,
  close,
  stage = "",
}: {
  mode: ProductFormMode;
  initialProduct?: ProductOverview | undefined;
  spaces: Space[];
  close: () => void;
  stage?: string;
}) {
  const c = useCopy(),
    errorText = useErrorText(),
    navigate = useNavigate(),
    refresh = useRefreshProducts();
  // Freeze the revision while a form is open. A refetch must not replace the version being edited.
  const [product] = useState(initialProduct);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [issued, setIssued] = useState<IssuedProductSource | null>(null);
  const [release, setRelease] = useState(false),
    [kind, setKind] = useState<ProgressSourceKind>("custom");
  const attempt = useRef<{ input: string; id: string } | null>(null);
  const labels = {
    new: c("Создать продукт", "Create product"),
    edit: c("Изменить продукт", "Edit product"),
    entry: c("Добавить запись", "Add entry"),
    stage: c("Добавить этап", "Add stage"),
    source: c("Подключить источник", "Connect source"),
  };
  const url = product ? productUrl(product.id) : base;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const number = (key: string) => field(key).replace(",", ".");
    const name = field("name");
    const stageId = field("stageId") || null;
    setSaving(true);
    setError("");
    try {
      if (mode === "new" || mode === "edit") {
        const definition = { name, metric: field("metric"), unit: field("unit"), target: number("target") };
        const saved = await saveProductChange<ProductSummary>(
          mode === "new" ? base : url,
          mode === "new" ? { ...definition, spaceId: field("spaceId") } : { ...definition, version: product!.version },
          mode === "edit",
        );
        void refresh();
        close();
        void navigate("/products/" + saved.id);
        return;
      }
      if (mode === "stage")
        await saveProductChange(url + "/stages", {
          name,
          kind: release ? "release" : "stage",
          ...(field("ticketKey") ? { ticketKey: field("ticketKey").toUpperCase() } : {}),
        });
      if (mode === "entry") {
        const value = number("value"),
          body = field("body");
        if (!value && !body) {
          setError(c("Укажите значение или добавьте текст.", "Enter a value or a note."));
          return;
        }
        const input = JSON.stringify([stageId, body, value]);
        if (attempt.current?.input !== input) attempt.current = { input, id: crypto.randomUUID() };
        await saveProductChange(url + "/entries", {
          eventId: attempt.current.id,
          stageId,
          body,
          ...(value ? { value } : {}),
        });
      }
      if (mode === "source") {
        const action = kind === "sale" ? "add" : kind === "git" ? "note" : field("mode");
        const result = await saveProductChange<IssuedProductSource>(url + "/sources", {
          stageId,
          name,
          kind,
          mode: action,
        });
        setIssued(result);
      }
      void refresh();
      if (mode !== "source") close();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409)
        setError(
          mode === "stage"
            ? c("Эта карточка уже связана с этапом.", "This ticket is already linked.")
            : c("Данные изменились. Откройте форму заново.", "The product has changed. Reopen this form."),
        );
      else if (cause instanceof ApiError && cause.status === 400)
        setError(
          mode === "stage"
            ? c("Для выпуска укажите эпик из этого пространства.", "Choose an Epic in this space for a release.")
            : c(
                "Проверьте название и числа. Допустимо до шести знаков после запятой.",
                "Check the name and numbers. Use up to six decimal places.",
              ),
        );
      else setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }
  const readOnly = mode === "edit" && product?.value !== null;
  const numberPattern = "-?(?:0|[1-9][0-9]{0,17})(?:[.,][0-9]{1,6})?";
  return (
    <Dialog
      open
      title={issued ? c("Источник подключён", "Source connected") : labels[mode]}
      onClose={() => {
        if (!saving) close();
      }}
      className="progress-dialog"
    >
      {issued ? (
        <Connection issued={issued} close={close} />
      ) : (
        <form className="progress-form" onSubmit={(e) => void submit(e)}>
          {mode === "new" ? (
            <Select label={c("Пространство", "Space")} name="spaceId" required>
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          ) : null}
          {mode !== "entry" ? (
            <Input
              label={c("Название", "Name")}
              name="name"
              required
              maxLength={140}
              defaultValue={mode === "edit" ? product?.name : ""}
            />
          ) : null}
          {mode === "edit" || mode === "new" ? (
            <>
              <Input
                label={c("Что измеряем", "Metric")}
                name="metric"
                readOnly={readOnly}
                maxLength={100}
                required
                defaultValue={mode === "edit" ? product?.metric : ""}
              />
              <div className="progress-pair">
                <Input
                  label={c("Цель", "Target")}
                  name="target"
                  inputMode="decimal"
                  pattern={numberPattern.slice(2)}
                  required
                  defaultValue={mode === "edit" ? product?.target : ""}
                />
                <Input
                  label={c("Единица измерения", "Unit")}
                  name="unit"
                  readOnly={readOnly}
                  required
                  maxLength={32}
                  defaultValue={mode === "edit" ? product?.unit : ""}
                />
              </div>
              {readOnly ? (
                <p>
                  {c(
                    "После первого измерения показатель и единица закрепляются за журналом.",
                    "After the first measurement the metric and unit stay with this journal.",
                  )}
                </p>
              ) : null}
            </>
          ) : null}
          {mode === "stage" ? (
            <>
              <Select
                label={c("Вид этапа", "Stage kind")}
                value={release ? "release" : "stage"}
                onChange={(e) => setRelease(e.target.value === "release")}
              >
                <option value="stage">{c("Обычный этап", "Stage")}</option>
                <option value="release">{c("Выпуск по эпику", "Epic release")}</option>
              </Select>
              <Input
                label={release ? c("Ключ эпика", "Epic key") : c("Карточка, если нужна", "Ticket key, optional")}
                name="ticketKey"
                required={release}
                maxLength={128}
              />
            </>
          ) : null}
          {(mode === "entry" || mode === "source") && product ? (
            <StageField stages={product.stages} initial={stage} />
          ) : null}
          {mode === "entry" ? (
            <>
              <label>
                {c("Что изменилось", "What changed")}
                <textarea rows={4} maxLength={4000} name="body" />
              </label>
              <Input
                label={c("Новое значение", "New value") + " (" + product?.unit + ")"}
                name="value"
                pattern={numberPattern}
                inputMode="decimal"
                placeholder={c("Без изменения показателя", "Keep current value")}
              />
            </>
          ) : null}
          {mode === "source" ? (
            <>
              <Select
                label={c("События", "Events")}
                value={kind}
                onChange={(e) => setKind(e.target.value as ProgressSourceKind)}
              >
                <option value="custom">{c("Свои события", "Custom events")}</option>
                <option value="git">{c("Git · последний коммит", "Git · last commit")}</option>
                <option value="sale">{c("Продажи · оплата", "Sales · payment")}</option>
              </Select>
              {kind === "custom" ? (
                <Select label={c("Действие", "Action")} name="mode">
                  <option value="note">{c("Оставить заметку", "Add a note")}</option>
                  <option value="set">{c("Установить значение", "Set value")}</option>
                  <option value="add">{c("Изменить на величину", "Add an amount")}</option>
                </Select>
              ) : (
                <p>
                  {kind === "git"
                    ? c(
                        "В журнал попадёт сообщение последнего коммита. Показатель не изменится.",
                        "The last commit becomes a note. The metric does not change.",
                      )
                    : c(
                        "Каждая уникальная оплата увеличивает показатель на сумму платежа.",
                        "Each unique payment adds its amount to the metric.",
                      )}
                </p>
              )}
              <p>
                {c(
                  "Источник получит отдельный ключ только для отправки событий. Для Git нужен отправитель с поддержкой заголовка Authorization.",
                  "The source receives its own send-only key. Git requires a sender that supports the Authorization header.",
                )}
              </p>
            </>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          <div className="progress-actions">
            <Button type="button" variant="secondary" onClick={close} disabled={saving}>
              {c("Отмена", "Cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? c("Сохраняем…", "Saving…") : mode === "edit" ? c("Сохранить", "Save") : labels[mode]}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
