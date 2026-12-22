import { useRef, type PointerEvent, type MouseEvent } from "react";

type Pan = {
  id: number;
  x: number;
  y: number;
  left: number;
  top: number;
  vertical: Element;
  moved: boolean;
};

function verticalScroller(board: HTMLElement) {
  for (let node: HTMLElement | null = board; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}

export function useBoardPan() {
  const pan = useRef<Pan | null>(null);
  const dragged = useRef(false);

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId !== pan.current?.id) return;
    dragged.current = pan.current.moved;
    pan.current = null;
    event.currentTarget.classList.remove("is-panning");
  }

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      dragged.current = false;
      if (event.pointerType !== "mouse" || (event.button !== 1 && event.button !== 2) || event.shiftKey) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest("input,textarea,select,[contenteditable=true]")) return;
      const board = event.currentTarget;
      const vertical = verticalScroller(board);
      pan.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: board.scrollLeft,
        top: vertical.scrollTop,
        vertical,
        moved: false,
      };
      target.setPointerCapture(event.pointerId);
      event.preventDefault();
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = pan.current;
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!start.moved && Math.hypot(dx, dy) < 4) return;
      if (!start.moved) event.currentTarget.classList.add("is-panning");
      start.moved = true;
      event.currentTarget.scrollLeft = start.left - dx;
      start.vertical.scrollTop = start.top - dy;
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onAuxClick(event: MouseEvent<HTMLDivElement>) {
      if (dragged.current) event.preventDefault();
    },
    onContextMenu(event: MouseEvent<HTMLDivElement>) {
      // Some platforms open the menu on press, others on release. Shift always opts out.
      if (!event.shiftKey && (pan.current || dragged.current)) event.preventDefault();
    },
  };
}
