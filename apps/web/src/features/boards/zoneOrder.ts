import type { BoardZoneInput } from "@yourtask/contracts";

type Zone = BoardZoneInput;
export type ZonePlacement = "before" | "after" | "inside";

// Saved boards can list all groups first. The board orders siblings by array position.
export function orderedZones(zones: Zone[]): Zone[] {
  const children = new Map<string | null, Zone[]>();
  for (const zone of zones) {
    const siblings = children.get(zone.parentId) ?? [];
    siblings.push(zone);
    children.set(zone.parentId, siblings);
  }
  const result: Zone[] = [];
  const visit = (parent: string | null) => {
    for (const zone of children.get(parent) ?? []) {
      result.push(zone);
      visit(zone.id);
    }
  };
  visit(null);
  // Never drop a malformed or incomplete draft.
  return result.length === zones.length ? result : zones;
}

export function zoneDepth(zones: Zone[], id: string) {
  let depth = 0;
  let parent = zones.find((zone) => zone.id === id)?.parentId;
  while (parent && depth < zones.length) {
    depth++;
    parent = zones.find((zone) => zone.id === parent)?.parentId;
  }
  return depth;
}

export function moveZone(zones: Zone[], id: string, targetId: string, placement: ZonePlacement): Zone[] {
  const source = zones.find((zone) => zone.id === id);
  const target = zones.find((zone) => zone.id === targetId);
  if (!source || !target || id === targetId) return zones;
  const parentId = placement === "inside" ? targetId : target.parentId;
  const seen = new Set([id]);
  for (let parent = parentId; parent; parent = zones.find((zone) => zone.id === parent)?.parentId ?? null) {
    if (seen.has(parent)) return zones;
    seen.add(parent);
  }
  const next = zones.filter((zone) => zone !== source);
  const index = placement === "inside" ? next.length : next.indexOf(target) + Number(placement === "after");
  next.splice(index, 0, parentId === source.parentId ? source : { ...source, parentId });
  const result = orderedZones(next);
  return result.every((zone, i) => zone === zones[i]) ? zones : result;
}

export function shiftZone(zones: Zone[], id: string, delta: -1 | 1): Zone[] {
  const source = zones.find((zone) => zone.id === id);
  if (!source) return zones;
  const siblings = zones.filter((zone) => zone.parentId === source.parentId);
  const target = siblings[siblings.indexOf(source) + delta];
  return target ? moveZone(zones, id, target.id, delta < 0 ? "before" : "after") : zones;
}
