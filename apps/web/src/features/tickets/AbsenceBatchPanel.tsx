import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AbsenceBatchInput, AbsenceCreateRow, AbsenceDateRow, Ticket } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useAbsencePeople } from "../../api/absence";
import { useSaveFilter, useVocabulary } from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { QueryEditor } from "../search/QueryEditor";
type Preview = { count: number; days: number[]; writes: false; undoAvailable: boolean };
export function AbsenceBatchPanel({ spaceId, canBatch }: { spaceId: string; canBatch: boolean }) {
  const { locale } = useI18n(),
    ru = locale === "ru",
    errorText = useErrorText(),
    client = useQueryClient();
  const [open, setOpen] = useState(false),
    [kind, setKind] = useState<"create" | "dates">("create"),
    [personId, setPersonId] = useState("");
  const [createRows, setCreateRows] = useState<AbsenceCreateRow[]>([]),
    [dateRows, setDateRows] = useState<AbsenceDateRow[]>([]);
  const [startDate, setStartDate] = useState(""),
    [endDate, setEndDate] = useState(""),
    [query, setQuery] = useState(""),
    [filterName, setFilterName] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [review, setReview] = useState<{ input: string; result: Preview } | null>(null);
  const [operation, setOperation] = useState<{ operationId: string; items: Ticket[]; undoAvailable: boolean } | null>(
    null,
  );
  const people = useAbsencePeople(open && canBatch),
    vocabulary = useVocabulary();
  const options = useQuery({
    queryKey: ["absence-batch-options", spaceId],
    queryFn: () => api<{ typeId: string }>(`/api/v1/absence/batches/options?spaceId=${encodeURIComponent(spaceId)}`),
    enabled: canBatch,
  });
  const saveFilter = useSaveFilter();
  const input: AbsenceBatchInput =
    kind === "create" ? { requestId, spaceId, kind, rows: createRows } : { requestId, spaceId, kind, rows: dateRows };
  const fingerprint = JSON.stringify(input),
    rows = kind === "create" ? createRows : dateRows;
  const dirty = () => {
    setReview(null);
    setRequestId(crypto.randomUUID());
    setOperation(null);
  };
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["tickets"] });
    await client.invalidateQueries({ queryKey: ["boards"] });
  };
  const preview = useMutation({
    mutationFn: (body: AbsenceBatchInput) =>
      api<Preview>("/api/v1/absence/batches/preview", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: (result, body) => setReview({ input: JSON.stringify(body), result }),
  });
  const apply = useMutation({
    mutationFn: (body: AbsenceBatchInput) =>
      api<{ operationId: string; items: Ticket[]; undoAvailable: boolean }>("/api/v1/absence/batches", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: async (result) => {
      // A completed undo belongs to its operation, not to the next date batch.
      // Keep the receipt on a replay of the same operation.
      if (operation?.operationId !== result.operationId) undo.reset();
      setOperation(result);
      await refresh();
    },
  });
  const undo = useMutation({
    mutationFn: (id: string) => api("/api/v1/absence/batches/" + encodeURIComponent(id) + "/undo", { method: "POST" }),
    onSuccess: refresh,
  });
  const selection = useMutation({
    mutationFn: () =>
      api<{ items: (AbsenceDateRow & { title: string })[] }>(
        `/api/v1/absence/batches/selection?spaceId=${encodeURIComponent(spaceId)}&q=${encodeURIComponent(query)}`,
      ),
    onSuccess: (result) => {
      dirty();
      setDateRows(result.items.map(({ key, version, startDate, endDate }) => ({ key, version, startDate, endDate })));
    },
  });
  const filterQuery =
    options.data && startDate && endDate
      ? `type = ${JSON.stringify(options.data.typeId)} and space = ${JSON.stringify(spaceId)} and start <= ${JSON.stringify(endDate)} and due >= ${JSON.stringify(startDate)}`
      : "";
  if (!canBatch || !options.data) return null;
  const pending = apply.isPending || preview.isPending || undo.isPending;
  return (
    <Card>
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>{ru ? "Пакетный ввод и даты отсутствий" : "Batch absences and dates"}</summary>
        {open && (
          <div className="form-stack">
            <p>
              {ru
                ? "Первый и последний день включены. Карточки сохраняют историю, назначения и защищённые причины. Откат создания не удаляет карточки."
                : "First and last days are inclusive. Tickets retain history, assignments and protected reasons. Creation recovery never deletes tickets."}
            </p>
            <Select
              label={ru ? "Операция" : "Operation"}
              value={kind}
              disabled={pending}
              onChange={(event) => {
                dirty();
                setKind(event.target.value as "create" | "dates");
              }}
            >
              <option value="create">{ru ? "Создать отсутствия" : "Create absences"}</option>
              <option value="dates">{ru ? "Изменить даты" : "Edit dates"}</option>
            </Select>
            <div className="form-row">
              <Input
                type="date"
                label={ru ? "Первый день для новых строк" : "First day for new rows"}
                value={startDate}
                onChange={(event) => setStartDate(event.target.value)}
              />
              <Input
                type="date"
                label={ru ? "Последний день для новых строк" : "Last day for new rows"}
                value={endDate}
                onChange={(event) => setEndDate(event.target.value)}
              />
              <Button
                type="button"
                disabled={pending || !rows.length || !startDate || !endDate}
                onClick={() => {
                  dirty();
                  if (kind === "create") setCreateRows(createRows.map((row) => ({ ...row, startDate, endDate })));
                  else setDateRows(dateRows.map((row) => ({ ...row, startDate, endDate })));
                }}
              >
                {ru ? "Применить даты ко всем строкам" : "Set dates on all rows"}
              </Button>
            </div>
            {kind === "create" ? (
              <div className="form-row">
                <Select
                  label={ru ? "Добавить человека" : "Add person"}
                  value={personId}
                  disabled={pending}
                  onChange={(event) => setPersonId(event.target.value)}
                >
                  <option value="">{ru ? "Выберите человека" : "Choose a person"}</option>
                  {people.data?.items.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
                <Button
                  type="button"
                  disabled={pending || !personId || createRows.length >= 100}
                  onClick={() => {
                    dirty();
                    setCreateRows([...createRows, { personId, startDate, endDate, reason: "" }]);
                    setPersonId("");
                  }}
                >
                  {ru ? "Добавить строку" : "Add row"}
                </Button>
              </div>
            ) : (
              <>
                <QueryEditor value={query} onChange={setQuery} onSubmit={setQuery} vocabulary={vocabulary.data} />
                <Button type="button" disabled={pending || selection.isPending} onClick={() => selection.mutate()}>
                  {ru ? "Загрузить отсутствия по фильтру" : "Load absences by filter"}
                </Button>
              </>
            )}
            {rows.map((row, index) => (
              <fieldset key={index} disabled={pending}>
                <legend>
                  {"personId" in row
                    ? (people.data?.items.find((person) => person.id === row.personId)?.name ?? row.personId)
                    : row.key}
                </legend>
                <div className="form-row">
                  <Input
                    type="date"
                    label={ru ? "Первый день" : "First day"}
                    value={row.startDate}
                    onChange={(event) => {
                      dirty();
                      if (kind === "create")
                        setCreateRows(
                          createRows.map((r, i) => (i === index ? { ...r, startDate: event.target.value } : r)),
                        );
                      else
                        setDateRows(
                          dateRows.map((r, i) => (i === index ? { ...r, startDate: event.target.value } : r)),
                        );
                    }}
                  />
                  <Input
                    type="date"
                    label={ru ? "Последний день" : "Last day"}
                    value={row.endDate}
                    onChange={(event) => {
                      dirty();
                      if (kind === "create")
                        setCreateRows(
                          createRows.map((r, i) => (i === index ? { ...r, endDate: event.target.value } : r)),
                        );
                      else
                        setDateRows(dateRows.map((r, i) => (i === index ? { ...r, endDate: event.target.value } : r)));
                    }}
                  />
                  {"personId" in row && (
                    <Input
                      label={ru ? "Защищённая причина" : "Protected reason"}
                      value={row.reason ?? ""}
                      onChange={(event) => {
                        dirty();
                        setCreateRows(
                          createRows.map((r, i) => (i === index ? { ...r, reason: event.target.value } : r)),
                        );
                      }}
                    />
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      dirty();
                      if (kind === "create") setCreateRows(createRows.filter((_, i) => i !== index));
                      else setDateRows(dateRows.filter((_, i) => i !== index));
                    }}
                  >
                    {ru ? "Убрать строку" : "Remove row"}
                  </Button>
                </div>
              </fieldset>
            ))}
            <div className="button-row">
              <Button type="button" disabled={pending || !rows.length} onClick={() => preview.mutate(input)}>
                {ru ? "Проверить весь пакет" : "Preview the whole batch"}
              </Button>
              <Button
                type="button"
                disabled={pending || !review || review.input !== fingerprint}
                onClick={() => apply.mutate(input)}
              >
                {ru ? "Выполнить проверенный пакет" : "Apply reviewed batch"}
              </Button>
            </div>
            {review?.input === fingerprint && (
              <p role="status">
                {ru ? "Проверено строк" : "Rows validated"}: {review.result.count}.{" "}
                {ru ? "Календарных дней в строках" : "Calendar days per row"}: {review.result.days.join(", ")}.
              </p>
            )}
            {operation && (
              <div role="status">
                <p>
                  {ru ? "Пакет выполнен" : "Batch applied"}: {operation.items.length}
                </p>
                {operation.items.map((item) => (
                  <Link key={item.key} to={`/tickets/${item.key}`}>
                    {item.key}{" "}
                  </Link>
                ))}
                {operation.undoAvailable && (
                  <Button
                    type="button"
                    disabled={undo.isPending || undo.isSuccess}
                    onClick={() => undo.mutate(operation.operationId)}
                  >
                    {ru ? "Отменить изменение дат" : "Undo date changes"}
                  </Button>
                )}
              </div>
            )}
            <details>
              <summary>{ru ? "Сохранить группу отсутствий по периоду" : "Save an absence period filter"}</summary>
              <Input
                label={ru ? "Название фильтра" : "Filter name"}
                value={filterName}
                onChange={(event) => setFilterName(event.target.value)}
              />
              <Button
                type="button"
                disabled={!filterQuery || !filterName.trim() || saveFilter.isPending}
                onClick={() =>
                  saveFilter.mutate({ name: filterName.trim(), query: filterQuery, shared: false, spaceId: null })
                }
              >
                {ru ? "Сохранить фильтр" : "Save filter"}
              </Button>
              {filterQuery && (
                <Link to={`/search?q=${encodeURIComponent(filterQuery)}`}>{ru ? "Открыть группу" : "Open group"}</Link>
              )}
            </details>
            <Notice
              error={
                preview.error ||
                apply.error ||
                undo.error ||
                selection.error ||
                options.error ||
                people.error ||
                saveFilter.error
                  ? errorText(
                      preview.error ??
                        apply.error ??
                        undo.error ??
                        selection.error ??
                        options.error ??
                        people.error ??
                        saveFilter.error,
                    )
                  : null
              }
              onDismiss={() => {
                preview.reset();
                apply.reset();
                undo.reset();
                selection.reset();
                saveFilter.reset();
              }}
            />
          </div>
        )}
      </details>
    </Card>
  );
}
