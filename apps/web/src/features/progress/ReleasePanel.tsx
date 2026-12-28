import { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { DEFAULT_OUTCOMES, type ConfirmRelease, type ReleaseComposition, type ReleaseCard } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import { useLinkTypes } from "../../api/hooks";
import { Button, Select, Dialog } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useErrorText } from "../directory/shared";
import { productUrl, saveProductChange, useCopy } from "./products";

export function ReleasePanel({ productId, stageId, close }: { productId: string; stageId: string; close: () => void }) {
  const c = useCopy();
  const types = useLinkTypes();
  const [type, setType] = useState(""),
    [previous, setPrevious] = useState("");
  const url = productUrl(productId) + "/stages/" + encodeURIComponent(stageId) + "/release";
  const params = new URLSearchParams();
  if (type) params.set("planTypeId", type);
  if (previous) params.set("previousStageId", previous);
  const plan = useQuery({
    queryKey: ["tracked-products", productId, "release", stageId, type, previous],
    queryFn: ({ signal }) => api<ReleaseComposition>(url + "?" + params.toString(), { signal }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = plan.data;
  return (
    <section className="progress-release">
      <button type="button" className="release-return" onClick={close}>
        ← {c("Все этапы", "All stages")}
      </button>
      {plan.isError ? (
        <ErrorState error={plan.error} onRetry={() => void plan.refetch()} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <header className="progress-list-item">
            <h2>{data.stage.name}</h2>
            {data.stage.ticketKey ? (
              <Link to={"/tickets/" + encodeURIComponent(data.stage.ticketKey)}>{data.stage.ticketKey}</Link>
            ) : null}
          </header>
          {data.confirmedAt ? (
            <p>
              {c("Состав зафиксирован", "Confirmed")} {new Date(data.confirmedAt).toLocaleString()}.{" "}
              {data.previousStageId
                ? c("Основа — ", "Based on ") + data.availableBases.find((s) => s.id === data.previousStageId)?.name
                : ""}
            </p>
          ) : (
            <>
              <div className="release-choices">
                <Select
                  label={c("Предыдущий выпуск", "Previous release")}
                  value={previous}
                  onChange={(e) => setPrevious(e.target.value)}
                >
                  <option value="">{c("Начать с нуля", "Start from scratch")}</option>
                  {data.availableBases.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.ticketKey}
                    </option>
                  ))}
                </Select>
                <Select
                  label={c("Связь карточки с эпиком", "Ticket link to Epic")}
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                >
                  <option value="">{c("Выберите тип связи", "Choose a link type")}</option>
                  {types.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </div>
              {types.isError ? <ErrorState error={types.error} onRetry={() => void types.refetch()} /> : null}
              <p>
                {c("Новые и доработанные карточки добавляются через ", "Link new and updated tickets in ")}
                <Link to="/search">{c("поиск", "Search")}</Link>
                {c(". Предыдущий состав переносится автоматически.", ". The previous release is carried forward.")}
              </p>
            </>
          )}
          {data.planTypeId ? (
            <Composition
              key={data.snapshot ?? data.confirmedAt ?? type + previous}
              data={data}
              url={url}
              reload={() => void plan.refetch()}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
function Composition({ data, url, reload }: { data: ReleaseComposition; url: string; reload: () => void }) {
  const c = useCopy(),
    errorText = useErrorText(),
    client = useQueryClient();
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [changesOnly, setChangesOnly] = useState(false),
    [publish, setPublish] = useState(false);
  const [choice, choose] = useState(0);
  const attempt = useRef<string | null>(null);
  const options = data.outcomes.flatMap((s) => s.values.map((value) => ({ id: s.statusId, title: s.name, value })));
  const submit = useMutation({
    mutationFn: (body: ConfirmRelease) => saveProductChange(url, body),
    onSuccess: async () => {
      setPublish(false);
      await client.invalidateQueries();
    },
  });
  function confirm() {
    if (!data.snapshot || !data.planTypeId || !options[choice] || submit.isPending) return;
    attempt.current ??= crypto.randomUUID();
    submit.mutate({
      snapshot: data.snapshot,
      planTypeId: data.planTypeId,
      statusId: options[choice].id,
      outcome: options[choice].value,
      excludedKeys: [...excluded],
      ...(data.previousStageId ? { previousStageId: data.previousStageId } : {}),
      eventId: attempt.current,
    });
  }
  function toggle(key: string) {
    const next = new Set(excluded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setExcluded(next);
  }
  const action = (card: ReleaseCard) => (excluded.has(card.key) ? "exclude" : card.action);
  const labels = {
    carry: c("Из предыдущего", "Carried over"),
    include: c("Добавлено", "Added"),
    update: c("Доработано", "Updated"),
    exclude: c("Исключено", "Excluded"),
  };
  const changed = data.cards.filter((card) => action(card) !== "carry");
  const count = data.cards.filter((card) => action(card) !== "exclude").length;
  const err = submit.error;
  const canSubmit = data.canConfirm && options.length > 0 && data.snapshot;
  return (
    <>
      <header className="release-summary">
        <h3>
          {c("В составе", "Included")} · {count}
        </h3>
        <label>
          <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} />
          {c("Только изменения", "Changes only")} · {changed.length}
        </label>
        {!data.confirmedAt ? (
          <Button type="button" variant="secondary" onClick={reload}>
            {c("Перечитать связи", "Reload links")}
          </Button>
        ) : null}
      </header>
      {(changesOnly ? changed : data.cards).map((card) => (
        <div key={card.key} className="release-card">
          <Link to={"/tickets/" + encodeURIComponent(card.key)}>
            {card.key} · {card.title}
          </Link>
          <span>{labels[action(card)]}</span>
          {data.canConfirm ? (
            <button
              type="button"
              aria-label={(excluded.has(card.key) ? c("Вернуть ", "Include ") : c("Исключить ", "Exclude ")) + card.key}
              onClick={() => toggle(card.key)}
            >
              {excluded.has(card.key) ? c("Вернуть", "Include") : c("Исключить", "Exclude")}
            </button>
          ) : null}
        </div>
      ))}
      {!(changesOnly ? changed : data.cards).length ? (
        <p>{c("Нет доступных карточек.", "No matching tickets.")}</p>
      ) : null}
      {canSubmit ? (
        <div className="progress-actions">
          <Button
            type="button"
            onClick={() => {
              submit.reset();
              setPublish(true);
            }}
          >
            {c("Подтвердить выпуск", "Confirm release")}
          </Button>
        </div>
      ) : null}
      {!data.confirmedAt && !canSubmit ? (
        <p>
          {c(
            "Для подтверждения нужны доступ ко всему составу и доступный переход эпика в завершённый статус.",
            "Confirmation requires access to the whole selection and a permitted Epic completion.",
          )}
        </p>
      ) : null}
      {publish ? (
        <Dialog
          open
          onClose={() => {
            if (!submit.isPending) setPublish(false);
          }}
          title={c("Подтвердить выпуск?", "Confirm release?")}
        >
          <div className="progress-form">
            <strong>
              {data.stage.name} · {data.stage.ticketKey}
            </strong>
            <p>
              {c("В составе", "Included")} · {count}. {c("Исключено", "Excluded")} · {excluded.size}.
            </p>
            <p>
              {c(
                "Система проверит требования эпика и зафиксирует состав. Отредактировать его после выпуска нельзя.",
                "The Epic must meet its completion criteria. Its confirmed composition will be immutable.",
              )}
            </p>
            <Select
              label={c("Итог эпика", "Epic outcome")}
              value={String(choice)}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {options.map((o, i) => (
                <option key={o.id + "-" + o.value} value={i}>
                  {o.title} · {c(DEFAULT_OUTCOMES.find((v) => v.key === o.value)?.label ?? o.value, o.value)}
                </option>
              ))}
            </Select>
            {err ? (
              <p role="alert">
                {err instanceof ApiError && err.status === 422
                  ? c(
                      "Проверьте обязательные поля, QA и блокирующие связи в эпике. Выпуск не создан.",
                      "Check required fields, QA and blockers on the Epic. The release was not published.",
                    )
                  : err instanceof ApiError && err.status === 409
                    ? c(
                        "Состав или эпик изменились. Перечитайте связи.",
                        "The composition or Epic changed. Reload the links.",
                      )
                    : errorText(err)}
              </p>
            ) : null}
            <div className="progress-actions">
              <Button type="button" variant="secondary" disabled={submit.isPending} onClick={() => setPublish(false)}>
                {c("Отмена", "Cancel")}
              </Button>
              <Button type="button" loading={submit.isPending} onClick={confirm}>
                {c("Зафиксировать состав", "Confirm composition")}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
