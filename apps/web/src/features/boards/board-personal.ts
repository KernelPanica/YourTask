import { useState } from "react";

export const CARD_FIELDS = [
  "numbers",
  "type",
  "streams",
  "team",
  "tags",
  "parents",
  "links",
  "status",
  "assignees",
  "due",
  "priority",
  "progress",
] as const;
export type CardField = (typeof CARD_FIELDS)[number];
export type CardColor = "none" | "type" | "priority" | "status" | "team";
export interface BoardPersonal {
  backlogOpen: boolean;
  backlogFilterId: string;
  cardFields: CardField[] | null;
  cardColor: CardColor;
}
export const DEFAULT_PERSONAL: BoardPersonal = {
  backlogOpen: false,
  backlogFilterId: "",
  cardFields: null,
  cardColor: "none",
};
export function parsePersonal(raw: string | null): BoardPersonal {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object") return { ...DEFAULT_PERSONAL };
    return {
      backlogOpen: value.backlogOpen === true,
      backlogFilterId: typeof value.backlogFilterId === "string" ? value.backlogFilterId : "",
      cardFields: Array.isArray(value.cardFields)
        ? CARD_FIELDS.filter((field) => value.cardFields.includes(field))
        : null,
      cardColor: ["none", "type", "priority", "status", "team"].includes(value.cardColor) ? value.cardColor : "none",
    };
  } catch {
    return { ...DEFAULT_PERSONAL };
  }
}
export function personalKey(userId: string, boardId: string) {
  return `yourtask:board-personal:v1:${encodeURIComponent(userId)}:${encodeURIComponent(boardId)}`;
}
function read(key: string) {
  try {
    return parsePersonal(localStorage.getItem(key));
  } catch {
    return { ...DEFAULT_PERSONAL };
  }
}
/** Personal presentation only; ticket data and permissions always come from the API. */
export function useBoardPersonal(userId: string, boardId: string) {
  const key = personalKey(userId, boardId);
  const [state, setState] = useState(() => ({ key, value: read(key) }));
  const value = state.key === key ? state.value : read(key);
  const update = (patch: Partial<BoardPersonal>) => {
    setState((old) => {
      const next = { ...(old.key === key ? old.value : read(key)), ...patch };
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Storage can be disabled. */
      }
      return { key, value: next };
    });
  };
  return [value, update] as const;
}
export function cardAccent(source: CardColor, value: string | undefined) {
  if (source === "none" || !value) return undefined;
  let hash = 0;
  for (const char of value) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 58% 47%)`;
}
