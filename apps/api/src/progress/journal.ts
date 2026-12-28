import type { ProgressEntry, ProductMeasure, ProgressMode, ProgressSourceKind } from "@yourtask/contracts";
import { AppError } from "../errors.js";

export function invalid(field: string, reason: string): never {
  throw new AppError(400, "validation_failed", reason, [{ field, message: reason }]);
}
export function label(value: unknown, field: string, max = 140) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
  )
    invalid(field, "Provide a non-empty value within the limit");
  return value.trim();
}
// Six fractional digits, no floats. Integrations must send fractional units
// as strings so that e.g. a sale can never be rounded by JSON.parse.
export function decimal(value: unknown): bigint {
  const raw =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number" && Number.isSafeInteger(value)
        ? String(value)
        : "";
  if (!/^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(raw))
    invalid("value", "Use a decimal string with at most six fractional digits");
  const [integer, fraction = ""] = raw.split(".");
  return BigInt(integer + fraction.padEnd(6, "0"));
}
export function formatted(value: bigint) {
  const digits = (value < 0n ? -value : value).toString().padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return (value < 0n ? "-" : "") + digits.slice(0, -6) + (fraction ? "." + fraction : "");
}

export interface MeasurementRow {
  id: string;
  kind: ProgressEntry["kind"];
  amount: string | null;
  occurred_at: number;
}
export interface JournalRow extends MeasurementRow {
  stage_id: string | null;
  source_id: string | null;
}

/** Rows arrive in business-time order, with sequence breaking ties. Delivery
 * time is deliberately irrelevant: a late payment changes later totals. */
export function measureProgress() {
  let current: bigint | null = null;
  const series: ProductMeasure[] = [];
  return {
    add(row: MeasurementRow) {
      if (row.amount === null) return null;
      const n = decimal(row.amount);
      current = row.kind === "add" ? (current ?? 0n) + n : n;
      const date = new Date(row.occurred_at).toISOString().slice(0, 10);
      const value = formatted(current);
      if (series.at(-1)?.date === date) series.pop();
      series.push({ date, value, id: row.id });
      if (series.length > 12) series.shift();
      return value;
    },
    summary() {
      return { value: current === null ? null : formatted(current), series };
    },
  };
}

export function projectJournal(
  rows: JournalRow[],
  before?: string,
  filter: { stage?: string; source?: string; entry?: string } = {},
) {
  const progress = measureProgress();
  type Point = { id: string; value: string | null };
  const page: Point[] = [];
  let ended = false,
    hasMore = false,
    selected: Point | undefined;
  for (const row of rows) {
    const value = progress.add(row);
    if (
      (filter.stage && filter.stage !== row.stage_id) ||
      (filter.source && (filter.source === "manual" ? row.source_id !== null : row.source_id !== filter.source))
    )
      continue;
    if (before === row.id) ended = true;
    if (filter.entry === row.id) selected = { id: row.id, value };
    if (ended) continue;
    page.push({ id: row.id, value });
    if (page.length > 80) {
      page.shift();
      hasMore = true;
    }
  }
  if ((before && !ended) || (filter.entry && !selected))
    throw new AppError(404, "not_found", "Journal entry not found");
  return { selected, nextCursor: hasMore ? page[0]!.id : null, entries: page.reverse(), ...progress.summary() };
}

export interface EntryInput {
  eventId: string;
  body: string;
  kind: ProgressEntry["kind"];
  amount: string | null;
  occurredAt: number | null;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("body", "Expected an event");
  return value as Record<string, unknown>;
}
function occurrence(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value))
    invalid("occurredAt", "Supply an ISO timestamp including timezone");
  const time = Date.parse(value);
  if (!Number.isSafeInteger(time) || time < 0 || time > Date.now() + 300000)
    invalid("occurredAt", "Time is outside the accepted interval");
  return time;
}
export function decodeEvent(source: { kind: ProgressSourceKind; mode: ProgressMode }, raw: unknown): EntryInput {
  const body = record(raw);
  if (source.kind === "git") {
    const commits = Array.isArray(body.commits) ? body.commits : [];
    const head = record(body.head_commit ?? commits.at(-1));
    return {
      eventId: label(head.id ?? body.after, "id", 200),
      kind: "note",
      amount: null,
      body: label(head.message, "message", 4000),
      occurredAt: occurrence(head.timestamp),
    };
  }
  const sale = source.kind === "sale";
  const permitted = sale
    ? ["id", "paymentId", "amount", "description", "occurredAt"]
    : ["id", "eventId", "value", "text", "occurredAt"];
  if (Object.keys(body).some((k) => !permitted.includes(k))) invalid("body", "Unsupported event property");
  const value = sale ? body.amount : body.value;
  const text = sale ? body.description : body.text;
  const amount = source.mode === "note" || value === undefined ? null : formatted(decimal(value));
  if (sale && (amount === null || decimal(amount) <= 0n)) invalid("amount", "Payment amount must be positive");
  if (source.mode === "note" && value !== undefined) invalid("value", "This source only accepts notes");
  return {
    eventId: label((sale ? body.paymentId : body.eventId) ?? body.id, "eventId", 200),
    kind: amount === null ? "note" : source.mode,
    amount,
    body: text === undefined && amount !== null ? "" : label(text, "text", 4000),
    occurredAt: occurrence(body.occurredAt),
  };
}
