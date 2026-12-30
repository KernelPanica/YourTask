export interface BoardReturnPosition {
  left: number;
  top: number;
  page: number;
}
export interface BoardReturnFocus {
  key: string;
  part: "title" | "key";
}
export function focusBoardLink(area: HTMLElement | null, focus?: BoardReturnFocus) {
  if (!area || typeof focus?.key !== "string" || (focus.part !== "title" && focus.part !== "key")) return;
  const selector = `[data-board-key="${CSS.escape(focus.key)}"] [data-board-ticket-link="${focus.part}"]`;
  area.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
}

// A late board refresh can move the card after the drawer has returned focus.
// The old link is still identifiable when React detaches the article's ref.
export function preserveBoardLinkFocus(card: HTMLElement | null) {
  if (!card) return;
  return () => {
    const active = card.ownerDocument.activeElement;
    if (!(active instanceof HTMLElement) || !card.contains(active)) return;
    const key = card.dataset.boardKey;
    const part = active.dataset.boardTicketLink;
    const area = card.closest<HTMLElement>(".board-scroll");
    if (!key || !area || (part !== "key" && part !== "title")) return;
    queueMicrotask(() => {
      if (area.isConnected && !card.isConnected && active.ownerDocument.activeElement === active.ownerDocument.body)
        focusBoardLink(area, { key, part });
    });
  };
}

export function captureBoardPosition(): BoardReturnPosition {
  const area = document.querySelector<HTMLElement>(".board-scroll");
  return {
    left: area?.scrollLeft ?? 0,
    top: area?.scrollTop ?? 0,
    page: document.scrollingElement?.scrollTop ?? window.scrollY,
  };
}
