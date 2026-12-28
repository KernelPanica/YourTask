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
) {
  const allowed = ids.filter((id) => accs.get(id)?.level === "full");
  const metadata = new Map<string, ReportComplexityField>(),
    values = new Map<string, Record<string, string | null>>();
  if (!allowed.length) return { fields: [], values };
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
  };
}
