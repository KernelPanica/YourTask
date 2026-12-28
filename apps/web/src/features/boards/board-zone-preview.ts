import {
  boardLayout,
  UNMAPPED_ZONE,
  type BoardCard,
  type BoardPrefs,
  type BoardZone,
  type BoardZoneInput,
} from "@yourtask/contracts";

/** A local projection of already loaded cards, never a count of the whole board. */
export function boardZonePreview(
  saved: BoardZone[],
  draft: BoardZoneInput[],
  prefs: BoardPrefs,
  cards: Pick<BoardCard, "id" | "statusName">[],
) {
  const unique = [...new Map(cards.map((card) => [card.id, card])).values()];
  const statuses = unique.map((card) => card.statusName).filter(Boolean);
  const zones = draft.map((zone, position) => ({ ...zone, position, wipLimit: zone.wipLimit ?? null }));
  const before = boardLayout(saved, prefs, statuses),
    after = boardLayout(zones, prefs, statuses);
  const path = (items: BoardZone[], id: string) => {
    const result: string[] = [];
    const seen = new Set<string>();
    let zone = items.find((item) => item.id === id);
    while (zone && !seen.has(zone.id)) {
      seen.add(zone.id);
      result.unshift(`${zone.id}:${zone.name}`);
      zone = items.find((item) => item.id === zone?.parentId);
    }
    return result;
  };
  const signature = (items: BoardZone[], columns: typeof before.columns, status: string) => {
    const matches = columns.filter((column) => column.statuses.includes(status));
    if (matches.length !== 1) return null;
    const column = matches[0]!;
    return JSON.stringify([column.id, column.name, columns.indexOf(column), path(items, column.zoneId)]);
  };
  let affected = 0,
    unknown = 0;
  for (const card of unique) {
    const old = signature(saved, before.columns, card.statusName),
      next = signature(zones, after.columns, card.statusName);
    if (!card.statusName || old === null || next === null) unknown++;
    else if (old !== next) affected++;
  }
  return {
    loaded: unique.length,
    affected,
    unknown,
    columns: after.columns.map((column) => ({
      id: column.id,
      name: column.name,
      unmapped: column.id === UNMAPPED_ZONE,
      count: unique.filter((card) => column.statuses.includes(card.statusName)).length,
      statuses: column.statuses,
    })),
  };
}
