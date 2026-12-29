import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../api/client";
import { useMe } from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { Loading, ErrorState } from "../../app/states";
import { useI18n } from "../../i18n";
import { canAdministerTask } from "../directory/shared";
import "./planning-settings.css";

type Option = { id: string; name: string };
type Calendar = { week: number[][][]; exceptions?: Record<string, number[][]> };
type Schedule = { kind: "person" | "team"; id: string; from: string; calendar: Calendar };
type Slice = { spaceId: string; label: string };
export type PlanningSettings = {
  revision: number;
  spaces: Option[];
  people: Option[];
  teams: Option[];
  coreSpaceId?: string;
  slices: Slice[];
  schedules: Schedule[];
};
type Interval = [string, string];
type Exception = { key: number; date: string; slots: Interval[] };
type DraftSchedule = {
  key: number;
  kind: "person" | "team";
  id: string;
  from: string;
  week: Interval[][];
  exceptions: Exception[];
};
type Draft = { slices: (Slice & { key: number })[]; schedules: DraftSchedule[] };
type Text = (ru: string, en: string) => string;
let sequence = 0;
const key = () => ++sequence;
const time = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const slots = (rows: number[][]): Interval[] => rows.map((row) => [time(row[0]!), time(row[1]!)]);
export function planningDraft(data: PlanningSettings): Draft {
  return {
    slices: data.slices.map((s) => ({ ...s, key: key() })),
    schedules: data.schedules.map((s) => ({
      key: key(),
      kind: s.kind,
      id: s.id,
      from: s.from,
      week: s.calendar.week.map(slots),
      exceptions: Object.entries(s.calendar.exceptions ?? {}).map(([date, rows]) => ({
        key: key(),
        date,
        slots: slots(rows),
      })),
    })),
  };
}
const validDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().slice(0, 10) === date;
/** The transport is numeric; the editor keeps incomplete HH:MM input until validation succeeds. */
export function planningPayload(draft: Draft, settings: PlanningSettings, t: Text) {
  const invalid = (ru: string, en: string): never => {
    throw Error(t(ru, en));
  };
  if (draft.slices.length > 30 || draft.schedules.length > 500)
    invalid("Слишком много срезов или графиков.", "Too many slices or schedules.");
  const seen = new Set<string>();
  const slices = draft.slices.map((s) => {
    if (!s.label.trim() || s.label.length > 80 || !settings.spaces.some((p) => p.id === s.spaceId))
      invalid("Укажите название и пространство каждого среза.", "Provide a label and space for every slice.");
    if (seen.has(s.spaceId))
      invalid("Пространство может входить только в один срез.", "A space can appear in only one slice.");
    seen.add(s.spaceId);
    return { spaceId: s.spaceId, label: s.label.trim() };
  });
  function intervals(rows: Interval[], context: string) {
    let end = 0;
    return rows.map(([a, b]) => {
      const minute = (v: string) =>
        /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
          ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3))
          : v === "24:00"
            ? 1440
            : NaN;
      const start = minute(a),
        finish = minute(b);
      if (!Number.isFinite(start) || !Number.isFinite(finish) || start >= finish || start < end)
        invalid(
          `${context}: нужны интервалы ЧЧ:ММ по возрастанию, без пересечений.`,
          `${context}: use increasing HH:MM intervals without overlaps.`,
        );
      end = finish;
      return [start, finish];
    });
  }
  const schedules = draft.schedules.map((s, index) => {
    const context = t(`График ${index + 1}`, `Schedule ${index + 1}`),
      options = s.kind === "person" ? settings.people : settings.teams;
    if (!options.some((p) => p.id === s.id) || !validDate(s.from))
      invalid(
        `${context}: выберите участника или команду и дату начала.`,
        `${context}: choose a person or team and an effective date.`,
      );
    const identity = JSON.stringify([s.kind, s.id, s.from]);
    if (seen.has(identity))
      invalid(
        `${context}: повторяется назначение на ту же дату.`,
        `${context}: duplicate assignment on the same date.`,
      );
    seen.add(identity);
    const week = s.week.map((rows, day) => intervals(rows, context + t(`, день ${day}`, `, day ${day}`)));
    if (week.length !== 7 || !week.flat().length)
      invalid(
        `${context}: добавьте хотя бы один рабочий интервал недели.`,
        `${context}: add at least one weekly work interval.`,
      );
    const dates = new Set<string>(),
      exceptions: Record<string, number[][]> = {};
    for (const entry of s.exceptions) {
      if (!validDate(entry.date) || entry.date < s.from || dates.has(entry.date))
        invalid(
          `${context}: даты исключений должны быть уникальными и не раньше начала графика.`,
          `${context}: exception dates must be unique and not precede the effective date.`,
        );
      dates.add(entry.date);
      exceptions[entry.date] = intervals(entry.slots, context + " " + entry.date);
    }
    return { kind: s.kind, id: s.id, from: s.from, calendar: { week, exceptions } };
  });
  return { revision: settings.revision, slices, schedules };
}
function Intervals({
  value,
  onChange,
  label,
  t,
  disabled,
}: {
  value: Interval[];
  onChange: (value: Interval[]) => void;
  label: string;
  t: Text;
  disabled: boolean;
}) {
  return (
    <div className="planning-intervals">
      {!value.length && <span className="muted">{t("Выходной", "Non-working")}</span>}
      {value.map((slot, i) => (
        <div className="planning-slot" key={i}>
          <Input
            label={`${label} · ${t("Начало", "Start")} ${i + 1}`}
            value={slot[0]}
            placeholder="09:00"
            inputMode="numeric"
            maxLength={5}
            onChange={(event) => onChange(value.map((s, n) => (n === i ? [event.target.value, s[1]] : s)))}
          />
          <Input
            label={`${label} · ${t("Конец", "End")} ${i + 1}`}
            value={slot[1]}
            placeholder="18:00"
            inputMode="numeric"
            maxLength={5}
            onChange={(event) => onChange(value.map((s, n) => (n === i ? [s[0], event.target.value] : s)))}
          />
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            aria-label={`${label} · ${t("Удалить интервал", "Remove interval")} ${i + 1}`}
            onClick={() => onChange(value.filter((_, n) => n !== i))}
          >
            {t("Удалить", "Remove")}
          </Button>
        </div>
      ))}
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange([...value, ["", ""]])}>
        {t("Добавить интервал", "Add interval")}
      </Button>
    </div>
  );
}
export function PlanningSettingsPage() {
  const { locale } = useI18n(),
    t: Text = (ru, en) => (locale === "en" ? en : ru);
  const me = useMe(),
    allowed = canAdministerTask(me.data);
  const [settings, setSettings] = useState<PlanningSettings | null>(null),
    [draft, setDraft] = useState<Draft | null>(null),
    [baseline, setBaseline] = useState("");
  const [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState<unknown>(null),
    [message, setMessage] = useState(""),
    [conflict, setConflict] = useState(false);
  const alive = useRef(true),
    dirty = !!draft && JSON.stringify(draft) !== baseline;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError(null);
    setMessage("");
    try {
      const data = await api<PlanningSettings>("/api/v1/admin/planning", signal ? { signal } : {});
      if (!alive.current || signal?.aborted) return;
      const next = planningDraft(data);
      setSettings(data);
      setDraft(next);
      setBaseline(JSON.stringify(next));
      setConflict(false);
    } catch (cause) {
      if (alive.current && !signal?.aborted) setError(cause);
    } finally {
      if (alive.current && !signal?.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    if (!allowed) return;
    const control = new AbortController();
    void load(control.signal);
    return () => control.abort();
  }, [allowed]);
  async function save() {
    if (!draft || !settings || saving) return;
    setError(null);
    setMessage("");
    let payload: ReturnType<typeof planningPayload>;
    try {
      payload = planningPayload(draft, settings, t);
    } catch (cause) {
      setError(cause);
      return;
    }
    setSaving(true);
    try {
      const saved = await api<{ revision: number }>("/api/v1/admin/planning", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      if (!alive.current) return;
      setSettings({ ...settings, revision: saved.revision });
      setBaseline(JSON.stringify(draft));
      setConflict(false);
      setMessage(t("Сохранено", "Saved"));
    } catch (cause) {
      if (alive.current) {
        setError(cause);
        if (cause instanceof ApiError && cause.status === 409) setConflict(true);
      }
    } finally {
      if (alive.current) setSaving(false);
    }
  }
  if (me.isPending) return <Loading />;
  if (!allowed)
    return (
      <section className="page">
        <h1>{t("Планирование", "Planning")}</h1>
        <p role="alert">
          {t("Настройки доступны администраторам Task.", "Task administrators can manage these settings.")}
        </p>
      </section>
    );
  const locked = loading || saving;
  const update = (index: number, patch: Partial<DraftSchedule>) =>
    setDraft((current) =>
      current
        ? { ...current, schedules: current.schedules.map((s, i) => (i === index ? { ...s, ...patch } : s)) }
        : null,
    );
  const days =
    locale === "en"
      ? ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
      : ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
  return (
    <section className="page planning-settings">
      <header>
        <h1>{t("Планирование", "Planning")}</h1>
        <p>
          {t(
            "Именованные срезы по пространствам и графики доступности, действующие с указанной даты.",
            "Named space slices and availability schedules effective from a chosen date.",
          )}
        </p>
      </header>
      {loading && <Loading />}
      {!!error &&
        (conflict ? (
          <p role="alert">
            {t(
              "Настройки изменились на сервере. Ваши правки сохранены в редакторе. Загрузите текущую версию и повторите изменения.",
              "Settings changed on the server. Your draft is retained. Load the current version and reapply your changes.",
            )}
          </p>
        ) : error instanceof ApiError ? (
          <ErrorState error={error} />
        ) : (
          <p role="alert">{error instanceof Error ? error.message : t("Не удалось сохранить.", "Unable to save.")}</p>
        ))}
      <div className="planning-actions">
        <Button type="button" disabled={!dirty || locked || conflict} onClick={() => void save()}>
          {saving ? t("Сохранение…", "Saving…") : t("Сохранить", "Save")}
        </Button>
        <Button type="button" variant="secondary" disabled={locked} onClick={() => void load()}>
          {dirty
            ? t("Загрузить сохранённое — сбросить правки", "Load saved settings — discard draft")
            : t("Обновить", "Reload")}
        </Button>
        <span role="status">{dirty ? t("Есть несохранённые изменения", "Unsaved changes") : message}</span>
      </div>
      {settings && draft && (
        <fieldset disabled={locked} className="planning-editor">
          <legend className="sr-only">{t("Настройки планирования", "Planning settings")}</legend>
          <Card>
            <h2>{t("Срезы", "Slices")}</h2>
            <p>
              {t(
                "Срез использует ID пространства; переименование не меняет состав.",
                "A slice uses a space ID; renaming does not change membership.",
              )}
            </p>
            {draft.slices.map((slice, index) => (
              <div className="planning-slice" key={slice.key}>
                <Select
                  label={t("Пространство", "Space")}
                  value={slice.spaceId}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      slices: draft.slices.map((s, i) => (i === index ? { ...s, spaceId: event.target.value } : s)),
                    })
                  }
                >
                  <option value="">{t("Выберите пространство", "Choose a space")}</option>
                  {settings.spaces.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </Select>
                <Input
                  label={t("Название среза", "Slice label")}
                  maxLength={80}
                  value={slice.label}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      slices: draft.slices.map((s, i) => (i === index ? { ...s, label: event.target.value } : s)),
                    })
                  }
                />
                <Button
                  variant="ghost"
                  onClick={() => setDraft({ ...draft, slices: draft.slices.filter((_, i) => i !== index) })}
                >
                  {t("Удалить срез", "Remove slice")}
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              disabled={draft.slices.length >= 30 || locked}
              onClick={() => setDraft({ ...draft, slices: [...draft.slices, { key: key(), spaceId: "", label: "" }] })}
            >
              {t("Добавить срез", "Add slice")}
            </Button>
          </Card>
          <Card>
            <h2>{t("Графики", "Schedules")}</h2>
            <p className="planning-hint">
              {t(
                "При разных графиках нескольких команд ёмкость не определяется. Укажите личный график сотрудника: он имеет приоритет. Новый график действует с даты начала; прежние периоды сохраняются.",
                "Conflicting schedules across teams leave capacity undefined. Add a personal schedule for the person: it takes priority. A new schedule applies from its effective date; previous periods remain.",
              )}
            </p>
            {draft.schedules.map((schedule, index) => (
              <details className="planning-schedule" key={schedule.key} open>
                <summary>
                  {(schedule.kind === "person" ? settings.people : settings.teams).find((p) => p.id === schedule.id)
                    ?.name ?? t("Новый график", "New schedule")}{" "}
                  · {schedule.from || t("Дата не указана", "No effective date")}
                </summary>
                <div className="planning-owner">
                  <Select
                    label={t("Для кого", "Applies to")}
                    value={schedule.kind}
                    onChange={(event) => update(index, { kind: event.target.value as "team" | "person", id: "" })}
                  >
                    <option value="team">{t("Команда", "Team")}</option>
                    <option value="person">{t("Сотрудник", "Person")}</option>
                  </Select>
                  <Select
                    label={schedule.kind === "person" ? t("Сотрудник", "Person") : t("Команда", "Team")}
                    value={schedule.id}
                    onChange={(event) => update(index, { id: event.target.value })}
                  >
                    <option value="">{t("Выберите", "Choose")}</option>
                    {(schedule.kind === "person" ? settings.people : settings.teams).map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    label={t("Действует с", "Effective from")}
                    type="date"
                    value={schedule.from}
                    onChange={(event) => update(index, { from: event.target.value })}
                  />
                </div>
                <h3>{t("Неделя: 0 — воскресенье", "Week: 0 is Sunday")}</h3>
                {schedule.week.map((rows, day) => (
                  <div className="planning-day" key={day}>
                    <h4>
                      {day} · {days[day]}
                    </h4>
                    <Intervals
                      value={rows}
                      label={days[day]!}
                      t={t}
                      disabled={locked}
                      onChange={(value) =>
                        update(index, { week: schedule.week.map((w, d) => (d === day ? value : w)) })
                      }
                    />
                  </div>
                ))}
                <h3>{t("Исключения по датам", "Date exceptions")}</h3>
                <p>
                  {t(
                    "Исключение заменяет весь день. Пустой список интервалов означает выходной.",
                    "An exception replaces the entire day. An empty interval list means a non-working day.",
                  )}
                </p>
                {schedule.exceptions.map((exception, n) => (
                  <div className="planning-exception" key={exception.key}>
                    <Input
                      label={t("Дата исключения", "Exception date")}
                      type="date"
                      min={schedule.from}
                      value={exception.date}
                      onChange={(event) =>
                        update(index, {
                          exceptions: schedule.exceptions.map((e, i) =>
                            i === n ? { ...e, date: event.target.value } : e,
                          ),
                        })
                      }
                    />
                    <Intervals
                      value={exception.slots}
                      label={exception.date || t("Исключение", "Exception")}
                      t={t}
                      disabled={locked}
                      onChange={(value) =>
                        update(index, {
                          exceptions: schedule.exceptions.map((e, i) => (i === n ? { ...e, slots: value } : e)),
                        })
                      }
                    />
                    <Button
                      variant="ghost"
                      onClick={() => update(index, { exceptions: schedule.exceptions.filter((_, i) => i !== n) })}
                    >
                      {t("Удалить исключение", "Remove exception")}
                    </Button>
                  </div>
                ))}
                <div className="planning-actions">
                  <Button
                    variant="secondary"
                    onClick={() =>
                      update(index, { exceptions: [...schedule.exceptions, { key: key(), date: "", slots: [] }] })
                    }
                  >
                    {t("Добавить исключение", "Add exception")}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setDraft({ ...draft, schedules: draft.schedules.filter((_, i) => i !== index) })}
                  >
                    {t("Удалить график", "Remove schedule")}
                  </Button>
                </div>
              </details>
            ))}
            <Button
              variant="secondary"
              disabled={locked || draft.schedules.length >= 500}
              onClick={() =>
                setDraft({
                  ...draft,
                  schedules: [
                    ...draft.schedules,
                    {
                      key: key(),
                      kind: "team",
                      id: "",
                      from: "",
                      week: Array.from({ length: 7 }, () => []),
                      exceptions: [],
                    },
                  ],
                })
              }
            >
              {t("Добавить график", "Add schedule")}
            </Button>
          </Card>
        </fieldset>
      )}
    </section>
  );
}
