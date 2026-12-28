import type { AutomationSchedule } from "@yourtask/contracts";
/** Calendar arithmetic uses date labels; it never assumes a local day is 24 elapsed hours. */
export function localScheduleTime(schedule: AutomationSchedule, now: number) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: schedule.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const date = `${values.year}-${values.month}-${values.day}`;
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  const ready = Number(values.hour) * 60 + Number(values.minute) >= schedule.hour * 60 + schedule.minute;
  const thursday = new Date(`${date}T12:00:00Z`);
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const weekYear = thursday.getUTCFullYear();
  const week = Math.ceil(((thursday.getTime() - Date.UTC(weekYear, 0, 1, 12)) / 86400000 + 1) / 7);
  return {
    date,
    weekday,
    ready,
    period: schedule.kind === "weekly" ? `week:${weekYear}-W${String(week).padStart(2, "0")}` : `day:${date}`,
  };
}
export function shiftCalendarDate(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
