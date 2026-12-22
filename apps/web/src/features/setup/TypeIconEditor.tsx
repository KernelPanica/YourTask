import { Check, MagnifyingGlass, ArrowCounterClockwise } from "@phosphor-icons/react";
import { useId, useState } from "react";
import { LEGACY_TYPE_ICONS, type TypeIcon } from "@yourtask/contracts";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { iconForeground, TypeMark } from "./shared";
import { MARK_CATALOG, MARK_GROUPS } from "./type-icon-catalog";
import { LEGACY_ICON_LABELS } from "./legacy-type-icons";
import "./type-icon-editor.css";

const BACKGROUNDS = [
  "#2563EB",
  "#0C5CAB",
  "#7C3AED",
  "#9333EA",
  "#BE185D",
  "#DC2626",
  "#D97706",
  "#FACC15",
  "#16A34A",
  "#0F766E",
  "#475569",
  "#E2E8F0",
] as const;
interface Appearance {
  icon: TypeIcon;
  color: string;
  iconColor: string | null;
}
const normal = (text: string) => text.toLocaleLowerCase().replaceAll("ё", "е");
const legacyGlyph: Record<string, string> = {
  lightning: "flash",
  "book-open": "book-open",
  "check-square": "checkbox-checked",
  megaphone: "megaphone",
  "flag-banner": "flag",
  palette: "color",
  film: "filmstrip",
  "music-note": "music-note-2",
  "game-controller": "xbox-controller",
  "arrows-clockwise": "arrow-sync",
  files: "document-multiple",
  "clipboard-text": "clipboard-checkmark",
  "magnifying-glass": "search",
  "shield-check": "shield-checkmark",
  "chat-circle-text": "comment",
  "git-branch": "branch",
  "test-tube": "beaker",
  "chart-line-up": "arrow-trending",
  "gear-six": "settings",
  "warning-circle": "warning",
};

export function TypeIconEditor({
  icon,
  color,
  iconColor,
  onChange,
  name,
}: Appearance & { onChange(value: Appearance): void; name?: string }) {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const groupId = useId();
  const [query, setQuery] = useState("");
  const selected = MARK_CATALOG.find((item) => icon.startsWith(`fluent:${item.id}:`));
  const [category, setCategory] = useState(String(selected?.group ?? 0));
  const filled = icon.endsWith(":filled");
  const background = color.toUpperCase();
  const foreground = (iconColor ?? iconForeground(color)).toUpperCase();
  const say = (a: string, b: string) => (ru ? a : b);
  const label = selected
    ? ru
      ? selected.label
      : selected.id.replaceAll("-", " ")
    : (LEGACY_ICON_LABELS[icon as keyof typeof LEGACY_ICON_LABELS]?.[ru ? 0 : 1] ?? icon);
  const words = normal(query.trim()).split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((word) => normal(text).includes(word));
  const options: { icon: TypeIcon; label: string }[] =
    category === "legacy" && !words.length
      ? LEGACY_TYPE_ICONS.map((id) => ({ icon: id, label: LEGACY_ICON_LABELS[id][ru ? 0 : 1] }))
      : MARK_CATALOG.filter(
          (item) =>
            (words.length || category === "all" || String(item.group) === category) &&
            matches(`${item.id} ${item.label} ${item.keys} ${MARK_GROUPS[item.group].join(" ")}`),
        ).map((item) => ({
          icon: `fluent:${item.id}:${filled ? "filled" : "regular"}`,
          label: ru ? item.label : item.id.replaceAll("-", " "),
        }));
  function setStyle(solid: boolean) {
    const id = selected?.id ?? legacyGlyph[icon] ?? icon;
    if (MARK_CATALOG.some((item) => item.id === id))
      onChange({ icon: `fluent:${id}:${solid ? "filled" : "regular"}` as TypeIcon, color, iconColor });
  }
  return (
    <fieldset className="type-icon-editor" data-testid="type-icon-editor">
      <legend>{t("types.iconEditor")}</legend>
      <div className="type-icon-editor__library">
        <div className="type-icon-editor__label">
          <strong>{say("Значок", "Icon")}</strong>
          <span>{label}</span>
        </div>
        <div className="type-icon-editor__filters">
          <label className="type-icon-editor__search">
            <MagnifyingGlass size={18} aria-hidden="true" />
            <input
              aria-label={say("Поиск значков", "Search icons")}
              placeholder={say("Поиск", "Search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <select
            aria-label={say("Категория значков", "Icon category")}
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            {MARK_GROUPS.map((item, index) => (
              <option value={index} key={item[1]}>
                {item[ru ? 0 : 1]}
              </option>
            ))}
            <option value="all">{say("Все значки", "All icons")}</option>
            <option value="legacy">{say("Прежние значки", "Legacy icons")}</option>
          </select>
        </div>
        <div className="type-icon-editor__grid" role="group" aria-label={say("Библиотека значков", "Icon library")}>
          {options.map((option) => (
            <label className="type-icon-editor__option" key={option.icon} title={option.label}>
              <input
                className="vh"
                type="radio"
                name={groupId}
                aria-label={option.label}
                checked={icon === option.icon}
                onChange={() => onChange({ icon: option.icon, color, iconColor })}
              />
              <TypeMark icon={option.icon} color="transparent" iconColor="currentColor" size={22} />
            </label>
          ))}
          {!options.length && (
            <div className="type-icon-editor__empty" role="status">
              {say("Таких значков нет", "No icons found")}
              <Button type="button" variant="secondary" onClick={() => setQuery("")}>
                {say("Очистить поиск", "Clear search")}
              </Button>
            </div>
          )}
        </div>
        <div className="type-icon-editor__styles" role="group" aria-label={say("Рисунок значка", "Icon style")}>
          <button type="button" aria-pressed={!filled} onClick={() => setStyle(false)}>
            {say("Контур", "Outline")}
          </button>
          <button type="button" aria-pressed={filled} onClick={() => setStyle(true)}>
            {say("Заливка", "Filled")}
          </button>
        </div>
      </div>
      <div className="type-icon-editor__appearance">
        <div className="type-icon-editor__label">
          <strong>{say("Предпросмотр", "Preview")}</strong>
        </div>
        <div className="type-icon-editor__preview" aria-label={t("types.iconPreview")}>
          <TypeMark icon={icon} color={color} iconColor={iconColor} size={26} />
          <div>
            <strong>{name?.trim() || say("Название типа", "Type name")}</strong>
            <span>{label}</span>
          </div>
        </div>
        <fieldset className="type-icon-editor__backgrounds">
          <legend className="ui-field__label">{t("types.iconBackground")}</legend>
          <div className="type-icon-editor__swatches">
            {BACKGROUNDS.map((option) => (
              <label
                className="type-icon-editor__swatch"
                key={option}
                title={option}
                style={{ backgroundColor: option, color: iconForeground(option) }}
              >
                <input
                  className="vh"
                  type="radio"
                  name={`${groupId}-background`}
                  aria-label={option}
                  checked={background === option}
                  onChange={() => onChange({ icon, color: option, iconColor })}
                />
                {background === option && <Check size={18} aria-hidden="true" />}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="type-icon-editor__colors">
          <Input
            type="color"
            label={t("types.iconCustomBackground")}
            value={background}
            onChange={(event) => onChange({ icon, color: event.target.value.toUpperCase(), iconColor })}
          />
          <Input
            type="color"
            label={t("types.iconForeground")}
            value={foreground}
            onChange={(event) => onChange({ icon, color, iconColor: event.target.value.toUpperCase() })}
          />
        </div>
        <div className="type-icon-editor__hex">
          <code>{background}</code>
          <code>{foreground}</code>
        </div>
        <Button
          type="button"
          variant="secondary"
          aria-pressed={iconColor === null}
          onClick={() => onChange({ icon, color, iconColor: null })}
        >
          <ArrowCounterClockwise size={16} aria-hidden="true" />
          {t("types.iconAutomaticColor")}
        </Button>
        <small>{say("Цвет рисунка подбирается под фон.", "The automatic icon color follows the background.")}</small>
      </div>
    </fieldset>
  );
}
