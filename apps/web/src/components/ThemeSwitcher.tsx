import { selectedColorMode } from "@yourworkspace/tokens/palettes";
import { StudioIcon } from "./StudioIcon";
import { useSyncExternalStore } from "react";
import { getTheme, setTheme, subscribeTheme } from "../appearance/theme";
import { useI18n } from "../i18n";
import { appearanceChoices } from "@yourworkspace/shell-ui";

export function ThemeSwitcher() {
  if (String(selectedColorMode) !== "adaptive") return null;
  return <AdaptiveThemeSwitcher />;
}

function AdaptiveThemeSwitcher() {
  const { t, locale } = useI18n();
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  return (
    <fieldset className="yws-theme-choices">
      <legend>{t("theme.label")}</legend>
      <div className="yws-theme-options">
        {appearanceChoices.map((choice) => (
          <label key={choice.value}>
            <input
              type="radio"
              name="theme"
              value={choice.value}
              checked={theme === choice.value}
              onChange={() => setTheme(choice.value)}
            />
            <StudioIcon name={choice.icon} size={22} />
            {choice[locale]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ThemeToggle() {
  const { locale } = useI18n();
  const dark = useSyncExternalStore(subscribeTheme, () => document.documentElement.dataset.theme === "dark");
  if (String(selectedColorMode) !== "adaptive") return null;
  const label = dark
    ? locale === "ru"
      ? "Включить светлую тему"
      : "Switch to light mode"
    : locale === "ru"
      ? "Включить тёмную тему"
      : "Switch to dark mode";
  return (
    <button
      className="ui-icon-button task-theme-toggle"
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <StudioIcon name={dark ? "Sun" : "Moon"} filled size={19} />
    </button>
  );
}
