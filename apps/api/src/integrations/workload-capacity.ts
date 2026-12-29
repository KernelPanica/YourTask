/** Explicit local work intervals, minutes since local midnight. No implied weekdays. */
export type WorkCalendar = { week: number[][][]; exceptions?: Record<string, number[][]> };
export type WorkloadCapacityConfig = {
  calendars?: Record<string, WorkCalendar>;
  fields?: { startMinute?: string; endMinute?: string; substitute?: string };
};
export function readWorkloadCapacityConfig(raw: string | undefined): WorkloadCapacityConfig | undefined {
  if (!raw?.trim()) return undefined;
  const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  const value = JSON.parse(raw) as WorkloadCapacityConfig;
  const intervals = (v: unknown): v is number[][] =>
    Array.isArray(v) &&
    v.every(
      (x, i) =>
        Array.isArray(x) &&
        x.length === 2 &&
        x.every(Number.isInteger) &&
        x[0] >= 0 &&
        x[1] <= 1440 &&
        x[0] < x[1] &&
        (i === 0 || v[i - 1][1] <= x[0]),
    );
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value.fields !== undefined &&
      (!record(value.fields) ||
        Object.entries(value.fields).some(
          ([k, x]) =>
            !["startMinute", "endMinute", "substitute"].includes(k) ||
            typeof x !== "string" ||
            !x.trim() ||
            x === "absence_reason",
        ))) ||
    (value.calendars !== undefined &&
      (!record(value.calendars) ||
        Object.values(value.calendars).some(
          (c) =>
            !record(c) ||
            !Array.isArray(c.week) ||
            c.week.length !== 7 ||
            !c.week.every(intervals) ||
            (c.exceptions !== undefined &&
              (!record(c.exceptions) ||
                Object.entries(c.exceptions).some(
                  ([d, v]) =>
                    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
                    !Number.isFinite(Date.parse(d)) ||
                    new Date(d).toISOString().slice(0, 10) !== d ||
                    !intervals(v),
                ))),
        )))
  )
    throw new Error("Invalid YOURTASK_WORKLOAD_CAPACITY");
  return value;
}

import type { Database } from "../db/index.js";
const configurations = new WeakMap<Database, WorkloadCapacityConfig>();
export function configureWorkloadCapacity(db: Database, config: WorkloadCapacityConfig | undefined) {
  if (config) configurations.set(db, config);
  else configurations.delete(db);
}
export function workloadCapacityConfiguration(db: Database) {
  return configurations.get(db);
}
export function calendarCapacity(
  calendar: WorkCalendar | undefined,
  hours: number | null,
  timezone: string | null,
  periods: { startDate: string; endDate: string; startMinute?: number; endMinute?: number }[],
  from: string,
  to: string,
  history: { from: string; calendar?: WorkCalendar }[] = [],
): number | null {
  if (history.length) {
    const begin = Date.parse(from),
      end = Date.parse(to);
    if (!Number.isFinite(begin) || !Number.isFinite(end) || begin > end || end - begin > 3660 * 86400000) return null;
    let total = 0;
    const boundaries = history.filter((h) => h.from > from && h.from <= to).map((h) => h.from);
    let start = from;
    for (const boundary of [...boundaries, null]) {
      const rule = history.filter((h) => h.from <= start).pop();
      const last = boundary ? new Date(Date.parse(boundary) - 86400000).toISOString().slice(0, 10) : to;
      const part = calendarCapacity(rule ? rule.calendar : calendar, hours, timezone, periods, start, last);
      if (part === null) return null;
      total += part;
      if (boundary) start = boundary;
    }
    return total;
  }
  if (!calendar || hours === null || !Number.isFinite(hours) || hours < 0 || !timezone) return null;
  try {
    if (!/^UTC[+-](?:0?\d|1[0-4])(?::[0-5]\d)?$/.test(timezone)) new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    return null;
  }
  const week = calendar.week.flat().reduce((n, slot) => n + slot[1]! - slot[0]!, 0);
  const start = Date.parse(from),
    end = Date.parse(to);
  if (!week || !Number.isFinite(start) || !Number.isFinite(end) || start > end || end - start > 3660 * 86400000)
    return null;
  let available = 0;
  for (let d = start; d <= end; d += 86400000) {
    const date = new Date(d).toISOString().slice(0, 10),
      slots = calendar.exceptions?.[date] ?? calendar.week[new Date(d).getUTCDay()]!;
    for (const slot of slots) {
      const a = slot[0]!,
        b = slot[1]!;
      const blocked = periods
        .filter((p) => p.startDate <= date && p.endDate >= date)
        .map((p) => [
          Math.max(a, p.startDate === date ? (p.startMinute ?? 0) : 0),
          Math.min(b, p.endDate === date ? (p.endMinute ?? 1440) : 1440),
        ])
        .filter(([x, y]) => y! > x!)
        .sort((x, y) => x[0]! - y[0]!);
      let cursor = a;
      for (const [x, y] of blocked) {
        available += Math.max(0, x! - cursor);
        cursor = Math.max(cursor, y!);
      }
      available += Math.max(0, b - cursor);
    }
  }
  return (available / week) * hours;
}
