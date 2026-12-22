import type { BoardCard } from "@yourtask/contracts";

export type Placement = "before" | "after" | "swap";
export type DropMark = { column: string; lane: string; key: string | null; placement: Placement };

/** Leave enough room to insert even on a compact, single-line card. */
export function placementAt(fraction: number, canSwap: boolean): Placement {
  if (canSwap && fraction >= 0.26 && fraction <= 0.74) return "swap";
  return fraction < 0.5 ? "before" : "after";
}

/** Keep intermediate cards in place on swap, and resolve insertions against the original list. */
export function reorderCards(keys: readonly string[], moving: string, anchor: string | null, placement: Placement) {
  if (moving === anchor) return null;
  const next = [...keys];
  const source = next.indexOf(moving);
  if (anchor !== null && !next.includes(anchor)) return null;
  if (placement === "swap") {
    if (source < 0 || !anchor) return null;
    next[source] = anchor;
    next[keys.indexOf(anchor)] = moving;
  } else {
    if (source >= 0) next.splice(source, 1);
    const at = anchor === null ? next.length : next.indexOf(anchor) + Number(placement === "after");
    next.splice(at, 0, moving);
  }
  return next.every((key, index) => keys[index] === key) ? null : next;
}

export function orderSnapshot(cards: readonly BoardCard[]) {
  return cards.map(({ key, version }) => ({ key, version }));
}
