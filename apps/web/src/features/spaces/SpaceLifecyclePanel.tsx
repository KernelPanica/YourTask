import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { SpaceLifecycleInventory, SpaceLifecyclePlan, SpaceLifecycleReview } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import "./space-lifecycle.css";
const labels: Record<string, [string, string]> = {
  sharedFilters: ["Общие фильтры досок", "Shared board filters"],
  hierarchyViews: ["Срезы иерархии", "Hierarchy views"],
  personalViews: ["Личные настройки досок", "Personal board preferences"],
  sprints: ["Спринты и их история", "Sprints and their history"],
  boards: ["Доски (представления)", "Boards (views)"],
  filters: ["Сохранённые и личные фильтры", "Saved and personal filters"],
  milestones: ["Вехи", "Milestones"],
  statusSchemes: ["Схемы статусов", "Status schemes"],
  boardTemplates: ["Шаблоны досок", "Board templates"],
  templateInstances: ["Записи применения шаблонов", "Template receipts"],
  templateSnapshot: ["Исходный снимок шаблона", "Original template snapshot"],
  automationRules: ["Правила событий", "Event rules"],
  schedules: ["Правила по расписанию", "Scheduled rules"],
  pinnedLinks: ["Закреплённые ссылки", "Pinned links"],
  grants: ["Выдачи прав", "Access grants"],
  profiles: ["Локальные профили", "Local profiles"],
  products: ["Журналы продуктов", "Product journals"],
  converters: ["Конвертеры оценок", "Estimate converters"],
  boardPins: ["Ссылки досок", "Board links"],
  historyEntries: ["История карточек", "Ticket history"],
  comments: ["Комментарии", "Comments"],
  attachments: ["Вложения", "Attachments"],
  peopleAssignments: ["Назначения и участники", "Assignments and participants"],
  visibilityRules: ["Индивидуальные разрешения видимости", "Individual visibility permissions"],
  legacyAliases: ["Исторические номера", "Legacy aliases"],
  sourceLinks: ["Ссылки на изменения в репозиториях", "Source change links"],
  documentReferences: ["Зарегистрированные ссылки Wiki", "Registered Wiki references"],
  externalLinks: ["Зарегистрированные веб-ссылки", "Registered web links"],
  ticketLinks: ["Связи карточек", "Ticket relations"],
  hierarchyLinks: ["Связи родителей и детей", "Parent and child relations"],
};
function SpaceLifecycleReviewPanel({ spaceId, restoring = false }: { spaceId: string; restoring?: boolean }) {
  const { locale } = useI18n(),
    ru = locale === "ru",
    client = useQueryClient(),
    navigate = useNavigate(),
    errorText = useErrorText();
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(""),
    [retained, setRetained] = useState<string[]>([]),
    [external, setExternal] = useState(false),
    [resume, setResume] = useState(false),
    [name, setName] = useState(""),
    [count, setCount] = useState(""),
    [draft, setDraft] = useState("");
  const inventory = useQuery({
    queryKey: ["space-lifecycle", spaceId],
    queryFn: () => api<SpaceLifecycleInventory>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/lifecycle`),
    enabled: open,
  });
  const history = useQuery({
    queryKey: ["space-lifecycle-history", spaceId],
    queryFn: () =>
      api<{ items: { id: string; actorName: string; at: number; action: string; reason: string }[] }>(
        `/api/v1/spaces/${encodeURIComponent(spaceId)}/lifecycle/history`,
      ),
    enabled: open,
  });
  const data = inventory.data;
  const review: SpaceLifecycleReview = {
    kind: restoring ? "restore" : "delete",
    reason,
    dispositions: Object.fromEntries(retained.map((k) => [k, "retain_inactive"])),
    acknowledgeExternalReferences: external,
    ...(restoring ? { resumeAutomations: resume } : {}),
  };
  const serialized = JSON.stringify(review);
  const preview = useMutation({
    mutationFn: () =>
      api<SpaceLifecyclePlan>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/lifecycle/preview`, {
        method: "POST",
        body: serialized,
      }),
    onSuccess: () => {
      setDraft(serialized);
      setName("");
      setCount("");
    },
  });
  const plan = preview.data && draft === serialized ? preview.data : undefined;
  const apply = useMutation({
    mutationFn: () =>
      api(`/api/v1/space-lifecycle-plans/${plan!.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ name, count: Number(count) }),
      }),
    onSuccess: () => {
      void client.invalidateQueries();
      if (!restoring) navigate("/spaces");
    },
  });
  const cancel = useMutation({
    mutationFn: () => api(`/api/v1/space-lifecycle-plans/${plan!.id}/cancel`, { method: "POST" }),
    onSuccess: () => {
      preview.reset();
      setDraft("");
    },
  });
  const error = inventory.error ?? preview.error ?? apply.error ?? cancel.error ?? history.error;
  const ready =
    data &&
    !inventory.isFetching &&
    !data.blockers.length &&
    reason.trim() &&
    external &&
    data.dependencies.every((d) => retained.includes(d.kind)) &&
    (!restoring || !data.enabledAutomations || resume);
  return (
    <section
      className="space-lifecycle"
      aria-label={ru ? "Удаление и восстановление пространства" : "Space deletion and recovery"}
    >
      <h3>
        {ru
          ? restoring
            ? "Восстановление пространства"
            : "Отдельное удаление пространства"
          : restoring
            ? "Recover space"
            : "Separate space deletion"}
      </h3>
      <p>
        {ru
          ? "Сохраняются идентификатор, адрес, права, журнал и метаданные. Физической очистки нет. Доски и настройки недоступны, пока пространство удалено."
          : "Identity, address, access grants, history and metadata are retained. Nothing is physically purged. Boards and settings remain unavailable while the space is deleted."}
      </p>
      <Button
        variant="secondary"
        onClick={() => {
          setOpen(true);
          setRetained([]);
          setExternal(false);
          setResume(false);
          setDraft("");
          preview.reset();
          apply.reset();
          cancel.reset();
          void inventory.refetch();
        }}
        loading={inventory.isFetching}
      >
        {ru ? "Проверить остаток и зависимости" : "Inspect remaining work and dependencies"}
      </Button>
      {open && data ? (
        <div className="space-lifecycle__review form-stack">
          <p>
            <strong>{data.space.name}</strong> · {ru ? "Карточек всего" : "Total issues"}: {data.tickets};{" "}
            {ru ? "неперенесённых" : "remaining"}: {data.liveTickets}; {ru ? "закрытых" : "closed"}:{" "}
            {data.closedTickets}; {ru ? "в архиве" : "archived"}: {data.archivedTickets}; {ru ? "в корзине" : "trashed"}
            : {data.trashedTickets}.
          </p>
          <p>
            {ru ? "Сохранённых перенаправлений" : "Retained redirects"}: {data.redirects}.{" "}
            {ru
              ? "Старые ключи открывают главный тикет по его текущим правам."
              : "Old keys resolve to the survivor under its current access permissions."}
          </p>
          {data.blockers.length ? (
            <div role="status">
              <strong>{ru ? "Сначала разрешите зависимости" : "Resolve dependencies first"}</strong>
              <ul>
                {data.blockers.map((b) => (
                  <li key={b.code}>
                    {b.count}:{" "}
                    {ru
                      ? ((
                          {
                            shared_filters_in_use:
                              "Открепите или явно замените общие фильтры на других активных досках перед удалением их исходного пространства.",
                            tickets_remaining:
                              "Перенесите все оставшиеся карточки, включая закрытые, архив и корзину, через предпросмотр выше.",
                            redirect_target_unresolved:
                              "Восстановите или перенесите главные карточки: перенаправление должно вести прямо в активное пространство.",
                            hierarchy_remaining:
                              "Перенесите связи родителя к главной карточке через пакет объединения.",
                          } as Record<string, string>
                        )[b.code] ?? b.remedy)
                      : b.remedy}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {data.dependencies.length ? (
            <fieldset className="space-lifecycle__dependencies">
              <legend>
                {ru
                  ? restoring
                    ? "Вернуть сохранённые зависимости"
                    : "Явно сохранить зависимости неактивными"
                  : restoring
                    ? "Restore retained dependencies"
                    : "Explicitly retain dependencies as inactive"}
              </legend>
              {data.dependencies.map((d) => (
                <label className="checkbox-inline" key={d.kind}>
                  <input
                    type="checkbox"
                    checked={retained.includes(d.kind)}
                    onChange={(e) =>
                      setRetained((keys) => (e.target.checked ? [...keys, d.kind] : keys.filter((k) => k !== d.kind)))
                    }
                  />
                  <span>
                    {labels[d.kind]?.[ru ? 0 : 1] ?? d.kind}: {d.count}
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <p className="ui-field__hint">
            {ru
              ? "Данные и личные настройки остаются у исходных объектов. Права не переносятся и не расширяются. После восстановления возвращаются те же объекты."
              : "Data and personal settings remain attached to their original objects. Grants are neither moved nor broadened. Recovery restores access to the same objects."}
          </p>
          <label className="checkbox-inline">
            <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
            <span>
              {ru
                ? "Внешние ссылки не удаляются; доступность удалённых систем и права Wiki здесь не подтверждаются."
                : "External references are retained; remote availability and Wiki permissions are not verified here."}
            </span>
          </label>
          {restoring && data.enabledAutomations > 0 ? (
            <label className="checkbox-inline">
              <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} />
              <span>
                {ru
                  ? `Разрешить возобновление ранее включённых правил: ${data.enabledAutomations}.`
                  : `Allow previously enabled rules to resume: ${data.enabledAutomations}.`}
              </span>
            </label>
          ) : null}
          <Input
            label={ru ? "Причина" : "Reason"}
            value={reason}
            maxLength={2000}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="space-lifecycle__actions">
            <Button disabled={!ready || preview.isPending} loading={preview.isPending} onClick={() => preview.mutate()}>
              {ru ? "Предпросмотр отдельного действия" : "Preview separate action"}
            </Button>
          </div>
          {plan ? (
            <div
              className="space-lifecycle__confirmation form-stack"
              role="region"
              aria-label={ru ? "Подтверждение пространства" : "Space confirmation"}
            >
              <p>
                {ru
                  ? `Подтверждается ${restoring ? "восстановление" : "удаление из активного каталога"} «${plan.expectedName}», карточек: ${plan.expectedCount}. Зависимости сохраняются. План действует до ${new Date(plan.expiresAt).toLocaleTimeString(locale)}.`
                  : `Confirm ${restoring ? "recovery" : "removal from the active catalog"} of “${plan.expectedName}”, ${plan.expectedCount} issues. Dependencies are retained. Plan expires at ${new Date(plan.expiresAt).toLocaleTimeString(locale)}.`}
              </p>
              <Input
                label={ru ? "Введите точное имя пространства" : "Enter the exact space name"}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
              />
              <Input
                label={ru ? "Введите подтверждённое количество карточек" : "Enter the reviewed issue count"}
                type="number"
                min={0}
                value={count}
                onChange={(e) => setCount(e.target.value)}
              />
              <div className="space-lifecycle__actions">
                <Button
                  disabled={
                    name !== plan.expectedName ||
                    count === "" ||
                    Number(count) !== plan.expectedCount ||
                    apply.isPending ||
                    cancel.isPending
                  }
                  loading={apply.isPending}
                  onClick={() => apply.mutate()}
                >
                  {ru
                    ? restoring
                      ? "Подтвердить восстановление"
                      : "Подтвердить удаление пространства"
                    : restoring
                      ? "Confirm space recovery"
                      : "Confirm space deletion"}
                </Button>
                <Button
                  variant="secondary"
                  disabled={apply.isPending || cancel.isPending}
                  onClick={() => cancel.mutate()}
                >
                  {ru ? "Отменить план" : "Cancel plan"}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {open && history.data?.items.length ? (
        <details>
          <summary>{ru ? "Журнал удаления и восстановления" : "Deletion and recovery journal"}</summary>
          <ul>
            {history.data.items.map((event) => (
              <li key={event.id}>
                <strong>
                  {ru
                    ? event.action === "delete"
                      ? "Удалено из каталога"
                      : "Восстановлено"
                    : event.action === "delete"
                      ? "Removed from catalog"
                      : "Recovered"}
                </strong>{" "}
                — {event.actorName}, {new Date(event.at).toLocaleString(locale)}. {event.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <Notice
        error={error ? `${errorText(error)}${error instanceof ApiError ? ` ${error.message}` : ""}` : null}
        onDismiss={() => {
          preview.reset();
          apply.reset();
          cancel.reset();
        }}
      />
    </section>
  );
}

export function SpaceLifecyclePanel(props: { spaceId: string; restoring?: boolean }) {
  return <SpaceLifecycleReviewPanel key={props.spaceId + String(props.restoring)} {...props} />;
}
