import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { json } from "../ticket-types/common.js";
import type { TicketService } from "../tickets/service.js";
import type { TicketAccess } from "../access/service.js";
export interface ReportComplexityField {
  id: string;
  key: string;
  name: string;
  scaleId: string;
  kind: "ordinal" | "numeric";
  unit: string | null;
  values: { id: string; label: string }[];
}
/** Only fields assigned to readable rows and unmasked for at least one of them. */
export async function reportComplexity(
  db: Database,
  tickets: TicketService,
  ids: string[],
  accs: Map<string, TicketAccess>,
  closures: Map<string, number> = new Map(),
) {
  const allowed = ids.filter((id) => accs.get(id)?.level === "full");
  const metadata = new Map<string, ReportComplexityField>(),
    values = new Map<string, Record<string, string | null>>();
  const closureValues = new Map<string, Record<string, string | null>>();
  if (!allowed.length) return { fields: [], values, closureValues };
  const masks = await tickets.access.maskedFieldsFor(new Map(allowed.map((id) => [id, accs.get(id)!.profiles])));
  const rows = (await db
    .prepare(
      `SELECT t.id,t.key,t.field_values,f.id AS field_id,f.key AS field_key,f.name,f.scale_id,s.kind,s.unit FROM tickets t JOIN ${jsonEach(db)}(?) j ON j.value=t.id JOIN ticket_type_fields tf ON tf.type_id=t.type_id JOIN ticket_fields f ON f.id=tf.field_id AND f.kind='estimate' JOIN estimate_scales s ON s.id=f.scale_id ORDER BY tf.position,f.id`,
    )
    .all(JSON.stringify(allowed))) as {
    id: string;
    key: string;
    field_values: string;
    field_id: string;
    field_key: string;
    name: string;
    scale_id: string;
    kind: "ordinal" | "numeric";
    unit: string | null;
  }[];
  const scaleIds = [...new Set(rows.map((r) => r.scale_id))];
  const options = scaleIds.length
    ? ((await db
        .prepare(
          `SELECT v.id,v.scale_id,v.label FROM estimate_scale_values v JOIN ${jsonEach(db)}(?) j ON j.value=v.scale_id ORDER BY v.position`,
        )
        .all(JSON.stringify(scaleIds))) as { id: string; scale_id: string; label: string }[])
    : [];
  // Only recorded values prove an estimate at closure. Initial values absent from
  // the journal and deleted/unresolvable scale entries remain unknown.
  const keys = new Map(
    rows
      .filter((row) => closures.has(row.key) && !masks.get(row.id)?.has(row.field_key))
      .map((row) => [row.id, row.key]),
  );
  const history = keys.size
    ? ((await db
        .prepare(
          `SELECT h.ticket_id,h.at,h.field,h.to_value FROM ticket_history h JOIN ${jsonEach(db)}(?) j ON j.value=h.ticket_id
           WHERE h.field IN (SELECT 'values.' || f.key FROM ticket_fields f WHERE f.kind='estimate')
           ORDER BY h.at,h.id`,
        )
        .all(JSON.stringify([...keys.keys()]))) as {
        ticket_id: string;
        at: number;
        field: string;
        to_value: string | null;
      }[])
    : [];
  const historical = new Map<string, Map<string, unknown>>();
  for (const event of history) {
    const key = keys.get(event.ticket_id);
    const cutoff = key ? closures.get(key) : undefined;
    if (cutoff === undefined || event.at > cutoff) continue;
    const entry = historical.get(event.ticket_id) ?? new Map<string, unknown>();
    entry.set(event.field.slice(7), json<{ raw?: unknown } | null>(event.to_value ?? "null", null)?.raw);
    historical.set(event.ticket_id, entry);
  }
  for (const row of rows) {
    if (masks.get(row.id)?.has(row.field_key)) continue;
    const field = metadata.get(row.field_id) ?? {
      id: row.field_id,
      key: row.field_key,
      name: row.name,
      scaleId: row.scale_id,
      kind: row.kind,
      unit: row.unit,
      values: options.filter((v) => v.scale_id === row.scale_id).map(({ id, label }) => ({ id, label })),
    };
    metadata.set(field.id, field);
    const raw = json<Record<string, unknown>>(row.field_values, {})[row.field_key];
    let value: string | null = null;
    if (row.kind === "ordinal" && typeof raw === "string" && field.values.some((v) => v.id === raw)) value = raw;
    const amount = typeof raw === "number" || (typeof raw === "string" && raw.trim()) ? Number(raw) : NaN;
    if (row.kind === "numeric" && Number.isFinite(amount) && amount >= 0) {
      value = String(amount);
      if (!field.values.some((v) => v.id === value)) field.values.push({ id: value, label: value });
    }
    const closedRaw = historical.get(row.id)?.get(row.field_key);
    let closedValue: string | null = null;
    if (row.kind === "ordinal" && typeof closedRaw === "string" && field.values.some((v) => v.id === closedRaw))
      closedValue = closedRaw;
    const closedAmount =
      typeof closedRaw === "number" || (typeof closedRaw === "string" && closedRaw.trim()) ? Number(closedRaw) : NaN;
    if (row.kind === "numeric" && Number.isFinite(closedAmount) && closedAmount >= 0) {
      closedValue = String(closedAmount);
      if (!field.values.some((v) => v.id === closedValue)) field.values.push({ id: closedValue, label: closedValue });
    }
    const closedEntry = closureValues.get(row.key) ?? {};
    closedEntry[field.id] = closedValue;
    closureValues.set(row.key, closedEntry);
    const entry = values.get(row.key) ?? {};
    entry[field.id] = value;
    values.set(row.key, entry);
  }
  return {
    fields: [...metadata.values()].map((field) => ({
      ...field,
      values: field.kind === "numeric" ? field.values.sort((a, b) => Number(a.id) - Number(b.id)) : field.values,
    })),
    values,
    closureValues,
  };
}
