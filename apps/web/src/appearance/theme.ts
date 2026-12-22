import { resolveTheme } from "@yourworkspace/client/theme";
import { selectedColorMode } from "@yourworkspace/tokens/palettes";
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

const storageKey = "yourtask.theme";
const darkQuery = "(prefers-color-scheme: dark)";
let currentTheme: Theme = "system";

const listeners = new Set<() => void>();

export function subscribeTheme(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function applyTheme() {
  if (String(selectedColorMode) !== "adaptive") currentTheme = selectedColorMode as Theme;
  document.documentElement.dataset.theme = resolveTheme(
    selectedColorMode,
    currentTheme,
    window.matchMedia?.(darkQuery)?.matches ?? false,
  );
  for (const listener of listeners) listener();
}

export function getTheme() {
  return currentTheme;
}

export function setTheme(theme: Theme) {
  currentTheme = String(selectedColorMode) === "adaptive" ? theme : (selectedColorMode as Theme);
  applyTheme();
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    // Keep the selection active even when browser storage is blocked.
  }
}

export function initializeTheme() {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === "light" || stored === "dark" || stored === "system") currentTheme = stored;
  } catch {
    // The system setting is the default.
  }
  applyTheme();
  window.matchMedia?.(darkQuery).addEventListener("change", applyTheme);
}
