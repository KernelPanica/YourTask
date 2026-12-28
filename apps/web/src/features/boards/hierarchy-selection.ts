import type { BoardCard } from "@yourtask/contracts";
export type HierarchyView = { id: string; name: string; typeIds: string[]; childDepth: number; version: number };
/** Breadth-first traversal handles multiple parents once and terminates even on malformed cyclic input. */
export function hierarchySelection<T extends Pick<BoardCard, "id" | "typeId" | "parents">>(
  cards: readonly T[],
  typeIds: readonly string[],
  childDepth: number,
): T[] {
  const types = new Set(typeIds);
  if (!types.size) return [...cards];
  const children = new Map<string, string[]>();
  for (const card of cards)
    for (const parent of card.parents) {
      const list = children.get(parent.id) ?? [];
      list.push(card.id);
      children.set(parent.id, list);
    }
  const seen = new Set(cards.filter((card) => types.has(card.typeId)).map((card) => card.id));
  let frontier = [...seen],
    depth = 0;
  while (frontier.length && (childDepth < 0 || depth < childDepth)) {
    const next: string[] = [];
    for (const id of frontier)
      for (const child of children.get(id) ?? [])
        if (!seen.has(child)) {
          seen.add(child);
          next.push(child);
        }
    frontier = next;
    depth++;
  }
  return cards.filter((card) => seen.has(card.id));
}
