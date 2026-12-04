import { useState } from "react";
import { getTheme, setTheme, THEMES, type Theme } from "../appearance/theme";
import { useI18n } from "../i18n";
import { Select } from "./ui";

export function ThemeSwitcher() {
  const { t } = useI18n();
  const [theme, setSelection] = useState(getTheme);

  return (
    <Select
      label={t("theme.label")}
      onChange={(event) => {
        const next = event.currentTarget.value as Theme;
        setTheme(next);
        setSelection(next);
      }}
      value={theme}
    >
      {THEMES.map((option) => (
        <option key={option} value={option}>
          {t(`theme.${option}`)}
        </option>
      ))}
    </Select>
  );
}
