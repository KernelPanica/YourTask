import type { ProductOverview, ProgressEntry } from "@yourtask/contracts";
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n } from "../../i18n";
import { measured, useCopy } from "./products";

export function ProductChart({ product, choose }: { product: ProductOverview; choose: (id: string) => void }) {
  const c = useCopy();
  const { locale } = useI18n();
  const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short" });
  const points = product.series;
  const top = Math.max(Number(product.target), ...points.map((p) => Number(p.value)));
  const low = Math.min(0, ...points.map((p) => Number(p.value)));
  const graph = points.map((point, i) => ({
    ...point,
    x: points.length > 1 ? (i / (points.length - 1)) * 100 : 50,
    y: ((top - Number(point.value)) / (top - low)) * 100,
  }));
  const path = graph.map((p, i) => (i ? "L" : "M") + p.x + " " + p.y).join(" ");
  return (
    <section className="progress-overview" aria-label={product.metric}>
      <div className="progress-value">
        <h2>{product.metric}</h2>
        <strong>{product.value === null ? c("Нет данных", "No data") : measured(product.value, product.unit)}</strong>
        <span>
          {c("Цель", "Target")} {measured(product.target, product.unit)}
        </span>
      </div>
      {points.length ? (
        <div
          className="progress-plot"
          role="group"
          aria-label={c(
            "Измерения по дням, UTC. Выберите точку для перехода к записи.",
            "Daily measurements, UTC. Choose a point to see its journal entry.",
          )}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0, 50, 100].map((y) => (
              <path
                key={y}
                d={"M0 " + y + " H100"}
                fill="none"
                stroke="var(--yw-line)"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {graph.length > 1 ? (
              <>
                <path d={path + " V100 H0 Z"} fill="currentColor" fillOpacity=".08" />
                <path d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              </>
            ) : null}
          </svg>
          {graph.map((p, i) => {
            const date = format.format(new Date(p.date));
            const label = date + " · " + measured(p.value, product.unit);
            return (
              <button
                type="button"
                className="progress-point"
                key={p.id}
                aria-label={label}
                aria-pressed={product.selected?.id === p.id}
                style={{ left: p.x + "%", top: p.y + "%" }}
                title={label}
                onClick={() => choose(p.id)}
              >
                {i === 0 || i === graph.length - 1 || (graph.length >= 5 && i === Math.floor(graph.length / 2)) ? (
                  <span style={{ top: "calc(" + (100 - p.y) + " * var(--plot-height) / 100 + 24px)" }}>{date}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : (
        <p>
          {c("Здесь появится график после первого измерения.", "The chart will appear after the first measurement.")}
        </p>
      )}
    </section>
  );
}

function Entry({ product, entry, focused }: { product: ProductOverview; entry: ProgressEntry; focused?: boolean }) {
  const c = useCopy(),
    { locale } = useI18n(),
    ref = useRef<HTMLElement>(null);
  const stage = product.stages.find((s) => s.id === entry.stageId);
  const date = new Date(entry.occurredAt);
  const received = new Date(entry.receivedAt);
  useEffect(() => {
    if (focused) ref.current?.focus({ preventScroll: true });
  }, [focused, entry.id]);
  return (
    <article className="progress-row" tabIndex={focused ? -1 : undefined} ref={ref}>
      <div aria-hidden="true">
        <StudioIcon name={entry.sourceId ? "GitBranch" : "UsersThree"} size={16} />
      </div>
      <div className="progress-body">
        <header>
          <strong>{entry.source ?? entry.author ?? c("Бывший участник", "Former member")}</strong>
          <time dateTime={entry.occurredAt} title={date.toLocaleString(locale)}>
            {date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
          </time>
          {entry.value !== null ? <b>{measured(entry.value, product.unit)}</b> : null}
        </header>
        {entry.body ? <p>{entry.body}</p> : null}
        {entry.kind === "add" && entry.amount !== null ? (
          <span>
            {c("Изменение", "Change")} {entry.amount.startsWith("-") ? "" : "+"}
            {measured(entry.amount, product.unit)}
          </span>
        ) : null}
        {stage ? (
          <div>
            {stage.ticketKey ? (
              <Link to={"/tickets/" + encodeURIComponent(stage.ticketKey)}>
                {stage.name} · {stage.ticketKey}
              </Link>
            ) : (
              <span>{stage.name}</span>
            )}
          </div>
        ) : null}
        {Math.abs(received.valueOf() - date.valueOf()) > 60000 ? (
          <small>
            {c("Получено", "Received")} {received.toLocaleString(locale)}
          </small>
        ) : null}
      </div>
    </article>
  );
}

export function ProgressJournal({
  product,
  entries,
  select,
  filter,
}: {
  product: ProductOverview;
  entries: ProgressEntry[];
  select: (key: string, value: string) => void;
  filter: URLSearchParams;
}) {
  const c = useCopy(),
    { locale } = useI18n();
  const selected = product.selected;
  const visible = selected ? entries.filter((entry) => entry.id !== selected.id) : entries;
  const date = (entry: ProgressEntry) =>
    new Date(entry.occurredAt).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  return (
    <div className="progress-log">
      <header>
        <h2>{c("Журнал", "Journal")}</h2>
        <div className="progress-filters">
          {product.stages.length ? (
            <select
              className="ui-input"
              aria-label={c("Этап журнала", "Journal stage")}
              value={filter.get("stage") ?? ""}
              onChange={(e) => select("stage", e.target.value)}
            >
              <option value="">{c("Все этапы", "All stages")}</option>
              {product.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : null}
          <select
            className="ui-input"
            aria-label={c("Источник записей", "Journal source")}
            value={filter.get("source") ?? ""}
            onChange={(e) => select("source", e.target.value)}
          >
            <option value="">{c("Все записи", "All entries")}</option>
            <option value="manual">{c("Вручную", "Manual")}</option>
            {product.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {filter.get("source") || filter.get("stage") || selected ? (
            <button type="button" onClick={() => select("", "")}>
              {c("Сбросить", "Reset")}
            </button>
          ) : null}
        </div>
      </header>
      {selected ? (
        <div className="progress-selected">
          <h3>{date(selected)}</h3>
          <Entry entry={selected} product={product} focused />
        </div>
      ) : null}
      {visible.length ? (
        visible.map((entry, i) => (
          <div key={entry.id}>
            {i === 0 || date(entry) !== date(visible[i - 1]!) ? <h3>{date(entry)}</h3> : null}
            <Entry entry={entry} product={product} />
          </div>
        ))
      ) : selected ? null : (
        <p>
          {filter.get("source") || filter.get("stage")
            ? c("По этим условиям записей нет.", "No entries match these filters.")
            : c("Записей пока нет.", "No updates yet.")}
        </p>
      )}
    </div>
  );
}
