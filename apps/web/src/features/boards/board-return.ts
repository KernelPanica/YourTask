export interface BoardReturnPosition {
  left: number;
  top: number;
  page: number;
}
export interface BoardReturnFocus {
  key: string;
  part: "title" | "key";
}
export function captureBoardPosition(): BoardReturnPosition {
  const area = document.querySelector<HTMLElement>(".board-scroll");
  return {
    left: area?.scrollLeft ?? 0,
    top: area?.scrollTop ?? 0,
    page: document.scrollingElement?.scrollTop ?? window.scrollY,
  };
}
