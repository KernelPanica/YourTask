import { estimateIn, type Converter, type ConverterEntry, type TimelineEstimate } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { visibleSql } from "../directory/common.js";
import { jsonEach } from "../db/product-sql.js";
import { json } from "../ticket-types/common.js";
import { scaleService } from "../ticket-types/scales.js";
export type EstimateRow = { id: string; type_id: string; space_id: string; field_values: string };
/** All I/O is per selection, never per ticket or per space. Converter inheritance matches scaleService. */
export async function timelineEstimates(
  db: Database,
  viewer: UserRow,
  rows: EstimateRow[],
  masks: Map<string, Set<string>>,
) {
  const result = new Map<string, TimelineEstimate[]>();
  if (!rows.length) return result;
  const catalog = await scaleService(db).list(viewer),
    days = catalog.find((s) => s.key === "days");
  const types = [...new Set(rows.map((r) => r.type_id))],
    spaces = [...new Set(rows.map((r) => r.space_id))];
  const fields = (await db
    .prepare(
      `SELECT tf.type_id,f.id,f.key,f.name,f.scale_id FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id JOIN ${jsonEach(db)}(?) j ON j.value=tf.type_id WHERE f.kind='estimate' AND ${visibleSql(viewer, "f.is_test")} ORDER BY tf.position,f.id`,
    )
    .all(JSON.stringify(types))) as { type_id: string; id: string; key: string; name: string; scale_id: string }[];
  const entries = (await db
    .prepare(
      `SELECT space_id,scale_id AS "scaleId",value_id AS "valueId",min_days AS "minDays",max_days AS "maxDays" FROM estimate_converter_entries WHERE space_id IS NULL OR space_id IN (SELECT value FROM ${jsonEach(db)}(?))`,
    )
    .all(JSON.stringify(spaces))) as (ConverterEntry & { space_id: string | null })[];
  const defaults = entries.filter((e) => e.space_id === null),
    converters = new Map<string, Converter>();
  for (const spaceId of spaces) {
    const own = entries.filter((e) => e.space_id === spaceId);
    converters.set(spaceId, { spaceId, inherited: !own.length, entries: own.length ? own : defaults });
  }
  for (const row of rows) {
    const values = json<Record<string, unknown>>(row.field_values, {}),
      estimates: TimelineEstimate[] = [];
    for (const field of fields.filter((f) => f.type_id === row.type_id)) {
      if (masks.get(row.id)?.has(field.key)) continue;
      const scale = catalog.find((s) => s.id === field.scale_id);
      if (!scale) continue;
      const raw = values[field.key];
      let value: string | number, valueLabel: string;
      if (scale.kind === "ordinal") {
        const option = typeof raw === "string" ? scale.values.find((v) => v.id === raw) : undefined;
        if (!option) continue;
        value = option.id;
        valueLabel = option.label;
      } else {
        const amount = typeof raw === "number" || (typeof raw === "string" && raw.trim()) ? Number(raw) : NaN;
        if (!Number.isFinite(amount) || amount < 0) continue;
        value = amount;
        valueLabel = String(amount);
      }
      const converter = converters.get(row.space_id)!;
      const range = days ? estimateIn([{ scaleId: scale.id, value }], days, catalog, converter) : null;
      const valid =
        range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.min >= 0 && range.max >= range.min;
      estimates.push({
        fieldId: field.id,
        fieldKey: field.key,
        label: field.name,
        kind: scale.kind === "ordinal" ? "rough" : "detailed",
        scaleId: scale.id,
        scaleKey: scale.key,
        scaleName: scale.name,
        value,
        valueLabel,
        unit: scale.unit,
        minDays: valid ? range.min : null,
        maxDays: valid ? range.max : null,
      });
    }
    result.set(row.id, estimates);
  }
  return result;
}
