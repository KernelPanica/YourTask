import { selectedColorMode } from "@yourworkspace/tokens/palettes";
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

const storageKey = "yourtask.theme";
const darkQuery = "(prefers-color-scheme: dark)";
let currentTheme: Theme = "system";

function applyTheme() {
  if (String(selectedColorMode) !== "adaptive") {
    currentTheme = selectedColorMode as Theme;
    document.documentElement.dataset.theme = selectedColorMode;
    return;
  }
  document.documentElement.dataset.theme =
    currentTheme === "system" ? (window.matchMedia?.(darkQuery).matches ? "dark" : "light") : currentTheme;
}

export function getTheme() {
  return currentTheme;
}

export function setTheme(theme: Theme) {
  currentTheme = String(selectedColorMode) === "adaptive" ? theme : selectedColorMode as Theme;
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
