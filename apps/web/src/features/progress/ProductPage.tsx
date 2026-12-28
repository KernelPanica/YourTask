import type { ProductOverview, ProductSource, Space } from "@yourtask/contracts";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useSpaces } from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { StudioIcon } from "../../components/StudioIcon";
import { Button, Dialog } from "../../components/ui";
import { useErrorText } from "../directory/shared";
import { ProductForm, type ProductFormMode } from "./ProductForm";
import { ProductChart, ProgressJournal } from "./ProgressJournal";
import { productUrl, saveProductChange, useCatalogue, useCopy, useProduct, useRefreshProducts } from "./products";
import { ReleasePanel } from "./ReleasePanel";
import "./progress.css";

function Source({ source, product }: { source: ProductSource; product: ProductOverview }) {
  const c = useCopy(),
    refresh = useRefreshProducts(),
    errorText = useErrorText();
  const [waiting, setWaiting] = useState(false),
    [error, setError] = useState(""),
    [revoke, setRevoke] = useState(false);
  const mode = { note: c("Заметка", "Note"), set: c("Значение", "Value"), add: c("Прибавление", "Increment") };
  const states = {
    active: c("Подключён", "Active"),
    paused: c("На паузе", "Paused"),
    revoked: c("Отозван", "Revoked"),
  };
  async function update(state: ProductSource["state"]) {
    setWaiting(true);
    setError("");
    setRevoke(false);
    try {
      await saveProductChange(productUrl(product.id) + "/sources/" + source.id, { state }, true);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setWaiting(false);
    }
  }
  return (
    <div className="progress-list-item">
      <div>
        <strong>{source.name}</strong>
        <p>
          {mode[source.mode]} · {states[source.state]}
          {source.stageId ? " · " + (product.stages.find((s) => s.id === source.stageId)?.name ?? "") : ""}
        </p>
      </div>
      {source.state !== "revoked" ? (
        <div className="progress-actions">
          <Button
            type="button"
            disabled={waiting}
            variant="secondary"
            onClick={() => void update(source.state === "active" ? "paused" : "active")}
          >
            {source.state === "active" ? c("Пауза", "Pause") : c("Возобновить", "Resume")}
          </Button>
          <Button type="button" disabled={waiting} variant="ghost" onClick={() => setRevoke(true)}>
            {c("Отозвать", "Revoke")}
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {revoke ? (
        <Dialog open onClose={() => setRevoke(false)} title={c("Отозвать ключ источника?", "Revoke the source key?")}>
          <p>
            {source.name}.{" "}
            {c(
              "Новые события перестанут поступать. Журнал сохранится. Для повторного подключения понадобится новый ключ.",
              "Events will stop. The journal will remain available. Reconnecting requires a new key.",
            )}
          </p>
          <div className="progress-actions">
            <Button type="button" variant="secondary" onClick={() => setRevoke(false)}>
              {c("Отмена", "Cancel")}
            </Button>
            <Button type="button" onClick={() => void update("revoked")}>
              {c("Отозвать", "Revoke")}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function Details({ id, spaces }: { id: string; spaces: Space[] }) {
  const c = useCopy();
  const [filter, setFilter] = useSearchParams();
  const log = useProduct(id, filter);
  const [form, setForm] = useState<ProductFormMode | null>(null);
  const product = log.data?.pages[0];
  function select(key: string, value: string) {
    const next =
      key && key !== "entry" && key !== "panel" && key !== "release"
        ? new URLSearchParams(filter)
        : new URLSearchParams();
    next.delete("entry");
    next.delete("panel");
    next.delete("release");
    if (key === "release") next.set("panel", "stages");
    if (key && value) next.set(key, value);
    else if (key) next.delete(key);
    setFilter(next, { replace: key !== "panel", preventScrollReset: true });
  }
  if (log.isError)
    return (
      <>
        <Link to={filter.size ? "/products/" + id : "/products"}>
          {filter.size ? c("Вернуться к продукту", "Back to product") : c("Все продукты", "All products")}
        </Link>
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      </>
    );
  if (!product) return <Loading />;
  const entries = log.data!.pages.flatMap((page) => page.entries);
  const sections = [
    {
      key: "progress",
      title: c("Прогресс", "Progress"),
      action: c("Добавить запись", "Add entry"),
      form: "entry" as const,
    },
    { key: "stages", title: c("Этапы", "Stages"), action: c("Добавить этап", "Add stage"), form: "stage" as const },
    ...(product.canConnect
      ? [
          {
            key: "inputs",
            title: c("Источники", "Sources"),
            action: c("Подключить источник", "Connect source"),
            form: "source" as const,
          },
        ]
      : []),
  ];
  const current = sections.find((s) => s.key === filter.get("panel")) ?? sections[0]!;
  const allStages = current.key === "stages";
  const selectedRelease = allStages
    ? product.stages.find((s) => s.kind === "release" && s.id === filter.get("release"))
    : null;
  const stages = (
    <div className="progress-section">
      {!allStages ? (
        <header>
          <h2>{c("Этапы", "Stages")}</h2>
          {product.canManage ? (
            <button type="button" aria-label={c("Добавить этап", "Add stage")} onClick={() => setForm("stage")}>
              <StudioIcon name="Plus" />
            </button>
          ) : null}
        </header>
      ) : null}
      {!product.stages.length ? <p>{c("Этапов пока нет.", "No stages yet.")}</p> : null}
      {product.stages.map((stage) => (
        <div key={stage.id} className="progress-list-item">
          <div>
            <button
              type="button"
              className="progress-name"
              onClick={() => select(stage.kind === "release" ? "release" : "stage", stage.id)}
            >
              {stage.name}
            </button>
            <p>
              {stage.kind === "release" ? c("Выпуск", "Release") : c("Этап", "Stage")}
              {stage.ticketKey ? (
                <>
                  {" · "}
                  <Link to={"/tickets/" + encodeURIComponent(stage.ticketKey)}>{stage.ticketKey}</Link>
                </>
              ) : null}
            </p>
          </div>
          {allStages ? (
            <div className="progress-actions">
              {stage.kind === "release" ? (
                <Button type="button" variant="secondary" onClick={() => select("release", stage.id)}>
                  {c("Состав выпуска", "Composition")}
                </Button>
              ) : null}
              <Button type="button" variant="secondary" onClick={() => select("stage", stage.id)}>
                {c("Открыть журнал", "View journal")}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
  return (
    <>
      <header className="progress-head">
        <div>
          <h1>
            <Link to="/products" title={c("Все продукты", "All products")}>
              {product.name}
              <StudioIcon name="CaretDown" size={16} />
            </Link>
          </h1>
          {product.canManage ? (
            <button type="button" aria-label={c("Изменить продукт", "Edit product")} onClick={() => setForm("edit")}>
              <StudioIcon name="PencilSimple" size={18} />
            </button>
          ) : null}
        </div>
        {product.canManage ? (
          <Button type="button" onClick={() => setForm(current.form)}>
            <StudioIcon name="Plus" size={16} />
            {current.action}
          </Button>
        ) : null}
      </header>
      <nav className="progress-nav" aria-label={product.name}>
        {sections.map((s) => (
          <button
            type="button"
            key={s.key}
            aria-current={s.key === current.key ? "page" : undefined}
            onClick={() => select("panel", s.key === "progress" ? "" : s.key)}
          >
            {s.title}
          </button>
        ))}
      </nav>
      {current.key === "progress" ? (
        <>
          <ProductChart product={product} choose={(entry) => select("entry", entry)} />
          <div className="progress-columns">
            <div>
              <ProgressJournal product={product} entries={entries} select={select} filter={filter} />
              {log.hasNextPage ? (
                <Button
                  disabled={log.isFetchingNextPage}
                  type="button"
                  variant="secondary"
                  onClick={() => void log.fetchNextPage()}
                >
                  {c("Показать предыдущие", "Show earlier entries")}
                </Button>
              ) : null}
            </div>
            <aside>
              {stages}
              {product.canConnect ? (
                <div className="progress-section">
                  <header>
                    <h2>{c("Источники", "Sources")}</h2>
                    <button
                      type="button"
                      aria-label={c("Подключить источник", "Connect source")}
                      onClick={() => setForm("source")}
                    >
                      <StudioIcon name="Plus" />
                    </button>
                  </header>
                  {product.sources.map((s) => (
                    <button className="progress-source" type="button" key={s.id} onClick={() => select("source", s.id)}>
                      <strong>{s.name}</strong>
                      <small>
                        {s.state === "revoked"
                          ? c("Отозван", "Revoked")
                          : s.state === "paused"
                            ? c("На паузе", "Paused")
                            : c("Записи источника", "Source entries")}
                      </small>
                    </button>
                  ))}
                  {!product.sources.length ? <p>{c("Нет подключений.", "No connections.")}</p> : null}
                </div>
              ) : null}
            </aside>
          </div>
        </>
      ) : selectedRelease ? (
        <ReleasePanel
          key={selectedRelease.id}
          productId={id}
          stageId={selectedRelease.id}
          close={() => select("panel", "stages")}
        />
      ) : allStages ? (
        stages
      ) : (
        <section>
          {product.sources.length ? (
            product.sources.map((source) => <Source key={source.id} source={source} product={product} />)
          ) : (
            <p>
              {c(
                "Подключите Git, продажи или собственные события. Каждое подключение пишет в этот журнал со своим ключом.",
                "Connect Git, sales or custom events. Each source writes to this journal with its own key.",
              )}
            </p>
          )}
        </section>
      )}
      {form ? (
        <ProductForm
          mode={form}
          initialProduct={product}
          spaces={spaces}
          close={() => setForm(null)}
          stage={filter.get("stage") ?? ""}
        />
      ) : null}
    </>
  );
}

function Catalogue({ spaces }: { spaces: Space[] }) {
  const c = useCopy(),
    list = useCatalogue();
  const [creating, setCreating] = useState(false);
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Loading />;
  const available = spaces.filter((space) => list.data.creatableSpaceIds.includes(space.id));
  return (
    <>
      <header className="progress-head">
        <h1>{c("Продукты", "Products")}</h1>
        {available.length ? (
          <Button type="button" onClick={() => setCreating(true)}>
            <StudioIcon name="Plus" size={16} />
            {c("Создать продукт", "Create product")}
          </Button>
        ) : null}
      </header>
      <div className="progress-catalogue">
        {list.data.items.map((product) => (
          <Link className="progress-list-item" key={product.id} to={"/products/" + product.id}>
            <div>
              <strong>{product.name}</strong>
              <p>{spaces.find((s) => s.id === product.spaceId)?.name}</p>
            </div>
            <span>
              {product.metric} · {product.target} {product.unit}
            </span>
          </Link>
        ))}
        {!list.data.items.length ? (
          <p>
            {available.length
              ? c(
                  "Создайте продукт, задайте цель и ведите журнал изменений.",
                  "Create a product, set a target and keep a journal.",
                )
              : c("Доступных продуктов пока нет.", "No products available yet.")}
          </p>
        ) : null}
      </div>
      {creating ? <ProductForm mode="new" close={() => setCreating(false)} spaces={available} /> : null}
    </>
  );
}
export default function ProductPage() {
  const { id } = useParams();
  const spaces = useSpaces();
  if (spaces.isError) return <ErrorState error={spaces.error} onRetry={() => void spaces.refetch()} />;
  if (!spaces.data) return <Loading />;
  return (
    <div className="page progress-page">
      {id ? <Details key={id} id={id} spaces={spaces.data.items} /> : <Catalogue spaces={spaces.data.items} />}
    </div>
  );
}
