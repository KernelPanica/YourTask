import { useLayoutEffect, type RefObject } from "react";

/** The same native scroller owns all lanes and both header levels. */
export function useBoardViewport(area: RefObject<HTMLDivElement | null>, dragging: boolean) {
  useLayoutEffect(() => {
    const board = area.current;
    const header = board?.querySelector<HTMLElement>(".board-head");
    if (!board || !header) return;
    const fit = () => board.style.setProperty("--board-sticky-height", `${header.offsetHeight}px`);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(header);
    return () => observer.disconnect();
  }, [area]);

  // Browsers start upward auto-scroll at the viewport edge, behind the sticky row.
  // Also respond at the first visible card, stopping immediately on drop or leave.
  useLayoutEffect(() => {
    const board = area.current;
    const header = board?.querySelector<HTMLElement>(".board-head");
    if (!board || !header || !dragging) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const step = () => {
      const { scrollLeft, scrollTop } = board;
      board.scrollBy(x, y);
      frame = board.scrollLeft !== scrollLeft || board.scrollTop !== scrollTop ? requestAnimationFrame(step) : 0;
    };
    const speed = (d: number) => Math.round(Math.max(0, 1 - Math.max(d, 0) / 36) * 10);
    const over = (event: DragEvent) => {
      const rect = board.getBoundingClientRect();
      const top = Math.min(header.getBoundingClientRect().bottom, rect.top + header.offsetHeight);
      x = speed(rect.right - event.clientX) - speed(event.clientX - rect.left);
      y = speed(rect.bottom - event.clientY) - speed(event.clientY - top);
      if (!x && !y) stop();
      else if (!frame) frame = requestAnimationFrame(step);
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && board.contains(event.relatedTarget))) stop();
    };
    // At a card boundary Chromium can emit only dragenter until the pointer moves again.
    board.addEventListener("dragenter", over);
    board.addEventListener("dragover", over);
    board.addEventListener("dragleave", leave);
    board.addEventListener("drop", stop);
    return () => {
      stop();
      board.removeEventListener("dragenter", over);
      board.removeEventListener("dragover", over);
      board.removeEventListener("dragleave", leave);
      board.removeEventListener("drop", stop);
    };
  }, [area, dragging]);
}
