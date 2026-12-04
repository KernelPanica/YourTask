import { Check } from "@phosphor-icons/react";
import { useId } from "react";
import { TYPE_ICONS, type TypeIcon } from "@yourtask/contracts";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { iconForeground, TypeMark } from "./shared";
import "./type-icon-editor.css";

const BACKGROUNDS = [
  "#7C3AED",
  "#9333EA",
  "#16A34A",
  "#2563EB",
  "#DC2626",
  "#D97706",
  "#0C5CAB",
  "#0F766E",
  "#BE185D",
  "#475569",
  "#FACC15",
  "#E2E8F0",
] as const;

const ICON_LABELS: Record<TypeIcon, readonly [ru: string, en: string]> = {
  target: ["Цель", "Target"],
  lightning: ["Молния", "Lightning"],
  "book-open": ["Книга", "Book"],
  "check-square": ["Отметка", "Check mark"],
  bug: ["Баг", "Bug"],
  megaphone: ["Мегафон", "Megaphone"],
  flag: ["Флаг", "Flag"],
  "flag-banner": ["Знамя", "Banner"],
  diamond: ["Ромб", "Diamond"],
  star: ["Звезда", "Star"],
  rocket: ["Ракета", "Rocket"],
  wrench: ["Инструмент", "Wrench"],
  palette: ["Палитра", "Palette"],
  film: ["Видео", "Film"],
  "music-note": ["Музыка", "Music"],
  code: ["Код", "Code"],
  "game-controller": ["Геймпад", "Game controller"],
  calendar: ["Календарь", "Calendar"],
  question: ["Вопрос", "Question"],
  cube: ["Куб", "Cube"],
  "arrows-clockwise": ["Повтор", "Repeat"],
  files: ["Документы", "Documents"],
  "clipboard-text": ["Чеклист", "Checklist"],
  "magnifying-glass": ["Исследование", "Investigation"],
  "shield-check": ["Безопасность", "Security"],
  "chat-circle-text": ["Обсуждение", "Discussion"],
  "git-branch": ["Ветка", "Branch"],
  "test-tube": ["Тестирование", "Testing"],
  "chart-line-up": ["График", "Chart"],
  "gear-six": ["Настройки", "Settings"],
  clock: ["Время", "Time"],
  "warning-circle": ["Предупреждение", "Warning"],
};

const DEFAULT_ICONS = ["target", "lightning", "book-open", "check-square", "bug", "megaphone"] as const;
const defaultIcons = new Set<TypeIcon>(DEFAULT_ICONS);
const MORE_ICONS = TYPE_ICONS.filter((icon) => !defaultIcons.has(icon));

interface Appearance {
  icon: TypeIcon;
  color: string;
  iconColor: string | null;
}

export function TypeIconEditor({
  icon,
  color,
  iconColor,
  onChange,
}: Appearance & { onChange(value: Appearance): void }) {
  const { t, locale } = useI18n();
  const group = useId();
  const background = color.toUpperCase();
  const foreground = (iconColor ?? iconForeground(color)).toUpperCase();

  function iconOptions(options: readonly TypeIcon[]) {
    return (
      <div className="type-icon-editor__choices">
        {options.map((option) => {
          const label = ICON_LABELS[option][locale === "ru" ? 0 : 1];
          return (
            <label className="type-icon-editor__option" key={option} title={label}>
              <input
                aria-label={label}
                checked={icon === option}
                className="vh"
                name={group}
                onChange={() => onChange({ icon: option, color, iconColor })}
                type="radio"
              />
              <TypeMark color={color} icon={option} iconColor={iconColor} />
              {icon === option ? (
                <Check aria-hidden="true" className="type-icon-editor__selected" size={12} weight="bold" />
              ) : null}
            </label>
          );
        })}
      </div>
    );
  }

  return (
    <fieldset className="type-icon-editor">
      <legend>{t("types.iconEditor")}</legend>
      <div className="type-icon-editor__preview">
        <TypeMark color={color} icon={icon} iconColor={iconColor} size={26} />
        <span>{t("types.iconPreview")}</span>
      </div>
      <div className="type-icon-editor__library">
        <span className="ui-field__label">{t("types.iconsDefault")}</span>
        {iconOptions(DEFAULT_ICONS)}
        <span className="ui-field__label">{t("types.iconsMore")}</span>
        {iconOptions(MORE_ICONS)}
      </div>
      <fieldset className="type-icon-editor__backgrounds">
        <legend className="ui-field__label">{t("types.iconColors")}</legend>
        <span className="ui-field__label">{t("types.iconBackground")}</span>
        <div className="type-icon-editor__choices">
          {BACKGROUNDS.map((option) => (
            <label className="type-icon-editor__option" key={option} title={option}>
              <input
                aria-label={option}
                checked={background === option}
                className="vh"
                name={`${group}-background`}
                onChange={() => onChange({ icon, color: option, iconColor })}
                type="radio"
              />
              <span className="type-icon-editor__swatch" style={{ backgroundColor: option }}>
                {background === option ? <Check aria-hidden="true" size={14} weight="bold" /> : null}
              </span>
            </label>
          ))}
        </div>
        <div className="type-icon-editor__custom">
          <Input
            label={t("types.iconCustomBackground")}
            onChange={(event) => onChange({ icon, color: event.target.value.toUpperCase(), iconColor })}
            type="color"
            value={background}
          />
          <code>{background}</code>
        </div>
        <div className="type-icon-editor__custom">
          <Input
            label={t("types.iconForeground")}
            onChange={(event) => onChange({ icon, color, iconColor: event.target.value.toUpperCase() })}
            type="color"
            value={foreground}
          />
          <Button
            aria-pressed={iconColor === null}
            onClick={() => onChange({ icon, color, iconColor: null })}
            type="button"
            variant="secondary"
          >
            {t("types.iconAutomaticColor")}
          </Button>
        </div>
      </fieldset>
    </fieldset>
  );
}
