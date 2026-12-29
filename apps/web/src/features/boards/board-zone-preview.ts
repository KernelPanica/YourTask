import {
  boardLayout,
  zoneKeyResolver,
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
  cards: (Pick<BoardCard, "id" | "statusName"> & { statusId?: string; typeId?: string })[],
) {
  const unique = [...new Map(cards.map((card) => [card.id, card])).values()];
  const beforeKey = zoneKeyResolver(saved),
    afterKey = zoneKeyResolver(draft);
  const oldKey = (card: (typeof unique)[number]) => beforeKey(card.statusId ?? "", card.statusName, card.typeId);
  const newKey = (card: (typeof unique)[number]) => afterKey(card.statusId ?? "", card.statusName, card.typeId);
  const zones = draft.map((zone, position) => ({ ...zone, position, wipLimit: zone.wipLimit ?? null }));
  const before = boardLayout(saved, prefs, unique.map(oldKey).filter(Boolean)),
    after = boardLayout(zones, prefs, unique.map(newKey).filter(Boolean));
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
    const old = signature(saved, before.columns, oldKey(card)),
      next = signature(zones, after.columns, newKey(card));
    if (!card.statusName || old === null || next === null) unknown++;
    else if (old !== next) affected++;
  }
  return {
    levelThreeCount: boardLayout(zones, { detail: 3, collapsed: [], hiddenLevels: [] }).columns.length,
    loaded: unique.length,
    affected,
    unknown,
    columns: after.columns.map((column) => ({
      id: column.id,
      name: column.name,
      unmapped: column.id === UNMAPPED_ZONE,
      count: unique.filter((card) => column.statuses.includes(newKey(card))).length,
      statuses: column.statuses,
    })),
  };
}
