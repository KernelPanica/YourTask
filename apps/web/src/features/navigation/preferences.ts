import { useCallback, useMemo, useSyncExternalStore } from "react";
export interface NavigationPreferences {
  favorites: string[];
  recent: string[];
  hidden: string[];
  order: string[];
  spaces: Record<string, boolean>;
  start: "last" | "mine" | "board";
  startBoard: string;
  mode: "spaces" | "flat";
}
const temporary = new Map<string, string>();
const eventName = "yourtask.navigation.preferences";
export const navigationKey = (userId: string) => `yourtask:navigation:v1:${encodeURIComponent(userId)}`;
const ids = (value: unknown) =>
  Array.isArray(value)
    ? [
        ...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 160)),
      ].slice(0, 100)
    : [];
export function readNavigation(raw: string | null): NavigationPreferences {
  let value: Partial<NavigationPreferences> = {};
  try {
    value = JSON.parse(raw ?? "{}");
    if (!value || typeof value !== "object") value = {};
  } catch {
    /* Defaults remain usable with malformed storage. */
  }
  return {
    favorites: ids(value.favorites),
    recent: ids(value.recent).slice(0, 12),
    hidden: ids(value.hidden),
    order: ids(value.order),
    spaces:
      value.spaces && typeof value.spaces === "object" && !Array.isArray(value.spaces)
        ? Object.fromEntries(
            Object.entries(value.spaces)
              .filter(([id, open]) => id.length <= 160 && typeof open === "boolean")
              .slice(0, 100),
          )
        : {},
    start: ["last", "mine", "board"].includes(value.start ?? "") ? value.start! : "last",
    startBoard: typeof value.startBoard === "string" && value.startBoard.length <= 160 ? value.startBoard : "",
    mode: value.mode === "flat" ? "flat" : "spaces",
  };
}
export function useNavigationPreferences(userId: string) {
  const key = navigationKey(userId);
  const subscribe = useCallback((changed: () => void) => {
    const listener = () => changed();
    window.addEventListener("storage", listener);
    window.addEventListener(eventName, listener);
    return () => {
      window.removeEventListener("storage", listener);
      window.removeEventListener(eventName, listener);
    };
  }, []);
  const get = useCallback(() => {
    try {
      return temporary.get(key) ?? localStorage.getItem(key) ?? "";
    } catch {
      return temporary.get(key) ?? "";
    }
  }, [key]);
  const raw = useSyncExternalStore(subscribe, get, () => "");
  const preferences = useMemo(() => readNavigation(raw), [raw]);
  const update = useCallback(
    (patch: Partial<NavigationPreferences>) => {
      const next = readNavigation(JSON.stringify({ ...readNavigation(get()), ...patch }));
      const raw = JSON.stringify(next);
      try {
        localStorage.setItem(key, raw);
        temporary.delete(key);
      } catch {
        temporary.set(key, raw);
      }
      window.dispatchEvent(new Event(eventName));
    },
    [get, key],
  );
  return [preferences, update] as const;
}
export function navigationBoards<T extends { id: string }>(boards: readonly T[], orderedIds: readonly string[]) {
  const rank = new Map(orderedIds.map((id, index) => [id, index]));
  return [...boards].sort(
    (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}
export function selectedBoards<T extends { id: string }>(boards: readonly T[], ids: readonly string[]) {
  const byId = new Map(boards.map((board) => [board.id, board]));
  return ids.flatMap((id) => {
    const board = byId.get(id);
    return board ? [board] : [];
  });
}
