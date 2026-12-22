import { UNMAPPED_ZONE, type BoardZone, type BoardZoneInput } from "@yourtask/contracts";
import { AppError } from "../errors.js";

/** Validate the entire zone tree before producing its ordered, normalized representation. */
export function normalizeBoardZones(input: readonly BoardZoneInput[]): BoardZone[] {
  const ids = new Set(input.map((zone) => zone.id));
  const errors: { field: string; message: string }[] = [];
  if (ids.size !== input.length) errors.push({ field: "zones", message: "zone ids repeat" });
  const owner = new Map<string, string>();
  input.forEach((zone, index) => {
    if (zone.color != null && !/^#[0-9a-f]{6}$/i.test(zone.color))
      errors.push({ field: `zones.${index}.color`, message: "expected #RRGGBB" });
    if (!zone.name.trim()) errors.push({ field: `zones.${index}.name`, message: "required" });
    if (zone.id === UNMAPPED_ZONE) errors.push({ field: `zones.${index}.id`, message: "reserved" });
    if (zone.parentId && !ids.has(zone.parentId)) {
      errors.push({ field: `zones.${index}.parentId`, message: "unknown parent" });
    }
    if (zone.wipLimit !== undefined && zone.wipLimit !== null && !(zone.wipLimit >= 1)) {
      errors.push({ field: `zones.${index}.wipLimit`, message: "1 or more" });
    }
    for (const status of zone.statuses) {
      const other = owner.get(status);
      if (other) errors.push({ field: `zones.${index}.statuses`, message: `«${status}» is already in ${other}` });
      owner.set(status, zone.name);
    }
  });
  const parentOf = new Map(input.map((zone) => [zone.id, zone.parentId]));
  for (const zone of input) {
    const seen = new Set<string>();
    let at: string | null | undefined = zone.id;
    while (at) {
      if (seen.has(at)) {
        errors.push({ field: "zones", message: `cycle at ${zone.name}` });
        break;
      }
      seen.add(at);
      at = parentOf.get(at) ?? null;
    }
  }
  if (errors.length) throw new AppError(400, "validation_failed", "The zone tree has errors", errors);
  return input.map((zone, index) => ({
    id: zone.id,
    ...(zone.color ? { color: zone.color.toLowerCase() } : {}),
    name: zone.name.trim(),
    parentId: zone.parentId,
    position: index,
    statuses: [...new Set(zone.statuses.map((status) => status.trim()).filter(Boolean))],
    wipLimit: zone.wipLimit ?? null,
  }));
}
