import {
  ArrowsClockwise,
  BookOpen,
  Bug,
  CalendarBlank,
  ChatCircleText,
  CheckSquare,
  ClipboardText,
  Clock,
  Code,
  ChartLineUp,
  Cube,
  Diamond,
  Files,
  FilmStrip,
  Flag,
  FlagBanner,
  GameController,
  GearSix,
  GitBranch,
  Lightning,
  MagnifyingGlass,
  Megaphone,
  MusicNote,
  Palette,
  Question,
  Rocket,
  ShieldCheck,
  Star,
  Target,
  TestTube,
  Wrench,
  WarningCircle,
  type Icon,
} from "@phosphor-icons/react";
import { createContext, forwardRef, useContext, useId, type TextareaHTMLAttributes } from "react";
import { Link } from "react-router-dom";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkFormatting } from "./markdown-formatting";
import "./markdown.css";
import { MARK_CATALOG } from "./type-icon-catalog";
import { toDays, type Converter, type DayRange, type EstimateScale, type TypeIcon } from "@yourtask/contracts";
import { useI18n } from "../../i18n";

export const ICONS: Partial<Record<TypeIcon, Icon>> = {
  target: Target,
  lightning: Lightning,
  "book-open": BookOpen,
  "check-square": CheckSquare,
  bug: Bug,
  megaphone: Megaphone,
  flag: Flag,
  "flag-banner": FlagBanner,
  diamond: Diamond,
  star: Star,
  rocket: Rocket,
  wrench: Wrench,
  palette: Palette,
  film: FilmStrip,
  "music-note": MusicNote,
  code: Code,
  "game-controller": GameController,
  calendar: CalendarBlank,
  question: Question,
  cube: Cube,
  "arrows-clockwise": ArrowsClockwise,
  files: Files,
  "clipboard-text": ClipboardText,
  "magnifying-glass": MagnifyingGlass,
  "shield-check": ShieldCheck,
  "chat-circle-text": ChatCircleText,
  "git-branch": GitBranch,
  "test-tube": TestTube,
  "chart-line-up": ChartLineUp,
  "gear-six": GearSix,
  clock: Clock,
  "warning-circle": WarningCircle,
};

export function iconForeground(color: string) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  if (!match) return "#FFFFFF";
  const linear = (channel: string) => {
    const srgb = Number.parseInt(channel, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(match[1]!) + 0.7152 * linear(match[2]!) + 0.0722 * linear(match[3]!);
  // At this threshold black and white have the same WCAG contrast ratio.
  return luminance > 0.179 ? "#000000" : "#FFFFFF";
}

/** Иконка и цвет типа — как в карточке и на доске. */
export function TypeMark({
  icon,
  color,
  iconColor,
  size = 18,
}: {
  icon: TypeIcon;
  color: string;
  iconColor?: string | null;
  size?: number;
}) {
  // Older partial records and independently loaded consumers may omit appearance.
  // Preserve the historical Cube fallback before parsing a new Fluent identifier.
  const identifier = typeof icon === "string" ? icon : "";
  const IconComponent = Object.hasOwn(ICONS, identifier) ? (ICONS[identifier as TypeIcon] ?? Cube) : Cube;
  const parsed = /^fluent:([^:]+):(regular|filled)$/.exec(identifier);
  const style = parsed?.[2];
  const fluent = parsed ? MARK_CATALOG.find((item) => item.id === parsed[1]) : undefined;
  return (
    <span
      aria-hidden="true"
      className="type-mark"
      style={{ backgroundColor: color, color: iconColor ?? iconForeground(color) }}
    >
      {fluent ? (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" focusable="false">
          {fluent.paths[style === "filled" ? 1 : 0].map((path, index) => (
            <path key={index} d={path} />
          ))}
        </svg>
      ) : (
        <IconComponent size={size} weight="bold" />
      )}
    </span>
  );
}

export const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }
>(function Textarea({ label, hint, ...props }, ref) {
  const id = useId();
  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <textarea {...props} aria-describedby={hint ? `${id}-hint` : undefined} className="ui-input" id={id} ref={ref} />
      {hint ? (
        <p className="ui-field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
});

const number = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);

/** «3–5» или «6» — диапазон дней. */
export function formatRange(range: DayRange, locale: string) {
  return range.min === range.max
    ? number(range.min, locale)
    : `${number(range.min, locale)}–${number(range.max, locale)}`;
}

/** Ориентир рядом с оценкой: «≈ 3–5 дн., ориентир» (R-2.26). Для шкалы «Дни» ориентир не нужен. */
export function useEstimateHint() {
  const { t, locale } = useI18n();
  return (scale: EstimateScale | undefined, value: string | number, converter: Converter | undefined) => {
    if (!scale || !converter || scale.key === "days") return null;
    const days = toDays(scale, value, converter);
    return days ? t("estimates.hint", { range: formatRange(days, locale) }) : null;
  };
}

/** Подпись значения оценки: «M» или «6 дн.». */
export function estimateLabel(scale: EstimateScale | undefined, value: string | number) {
  if (!scale) return String(value);
  if (scale.kind === "numeric") return `${value}${scale.unit ? ` ${scale.unit}` : ""}`;
  return scale.values.find((item) => item.id === value)?.label ?? String(value);
}

/** Упоминания, которые сервер распознал для этого зрителя: только они становятся ссылками. */
export interface MarkdownMentions {
  people: { login: string; id: string; name: string }[];
  tickets: { key: string; title: string; statusName: string | null }[];
  /** Документы YourWiki из блока ссылок: ссылка на них показывает живое название (R-2.24). */
  documents?: { url: string; title: string | null }[];
  /** Вложения тикета: `![…](/api/v1/attachments/…)` показывается картинкой или видео (YT-13). */
  attachments?: { url: string; name: string; group: "image" | "video" | "document" }[];
}

/** Markdown AST nodes used by the permission-aware mention transform. */
interface MentionNode {
  type: string;
  value?: string;
  depth?: number;
  children?: MentionNode[];
  url?: string;
  data?: { hProperties: { className: string; title: string } };
}

// Reject browser-normalized protocol-relative paths as well as executable schemes.
function safeMarkdownUrl(url: string) {
  if (/[\\\u0000-\u0020\u007f]/.test(url) || /%5c|%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(url)) return "";
  return /^(?:https?:\/\/|\/(?!\/)|#)/i.test(url) ? url : "";
}

const MarkdownContext = createContext<{ mentions: MarkdownMentions | undefined; documentLabel: string }>({
  mentions: undefined,
  documentLabel: "YourWiki",
});

const markdownComponents: Components = {
  a({ href, children, className, title }) {
    const { mentions, documentLabel } = useContext(MarkdownContext);
    const document = mentions?.documents?.find((item) => item.url === href);
    if (document && !document.title) return <span>{documentLabel}</span>;
    const label = document?.title ?? children;
    if (!href) return <span>{label}</span>;
    if (href.startsWith("/") || href.startsWith("#"))
      return (
        <Link className={className} title={title} to={href}>
          {label}
        </Link>
      );
    return (
      <a href={href} title={title} rel="noopener noreferrer nofollow" target="_blank">
        {label}
      </a>
    );
  },
  img({ src, alt }) {
    const { mentions } = useContext(MarkdownContext);
    const attachment =
      typeof src === "string" && /^\/api\/v1\/attachments\/[\w-]+$/.test(src)
        ? mentions?.attachments?.find((item) => item.url === src)
        : undefined;
    if (attachment?.group === "image")
      return <img alt={alt ?? ""} className="md-media" loading="lazy" src={attachment.url} />;
    if (attachment?.group === "video")
      return <video aria-label={alt} className="md-media" controls preload="metadata" src={attachment.url} />;
    if (attachment) return <a href={attachment.url}>{alt || attachment.name}</a>;
    return <span>{alt}</span>;
  },
  table: ({ children }) => (
    <div className="md-table-scroll">
      <table>{children}</table>
    </div>
  ),
};

/**
 * CommonMark + GFM with inert underline and spoiler blocks rendered as React elements.
 * Mentions are expanded only in prose and only from the viewer's resolved records.
 */
export type PreviewProps = { source: string; mentions?: MarkdownMentions | undefined };
export function MarkdownPreview({
  source,
  mentions,
  rehypePlugins = [],
}: PreviewProps & Pick<Options, "rehypePlugins">) {
  const { t } = useI18n();
  function remarkMentions() {
    return (tree: unknown) => {
      function visit(node: MentionNode) {
        if (["link", "linkReference", "image", "imageReference", "code", "inlineCode", "html"].includes(node.type))
          return;
        if (node.type === "heading" && node.depth) node.depth = Math.min(node.depth + 1, 6);
        if (!node.children) return;
        node.children = node.children.flatMap((child): MentionNode[] => {
          if (child.type !== "text" || !child.value) {
            visit(child);
            return [child];
          }
          const parts: MentionNode[] = [];
          const pattern = /(?<![\w@.])@[A-Za-z0-9][A-Za-z0-9._-]{1,63}|\b[A-Z][A-Z0-9]{0,9}-\d+\b/g;
          let start = 0;
          for (const match of child.value.matchAll(pattern)) {
            const token = match[0];
            const person = token.startsWith("@")
              ? mentions?.people.find(
                  (item) =>
                    item.login.toLowerCase() ===
                    token
                      .slice(1)
                      .replace(/[._-]+$/, "")
                      .toLowerCase(),
                )
              : undefined;
            const ticket = mentions?.tickets.find((item) => item.key === token);
            if (!person && !ticket) continue;
            parts.push({ type: "text", value: child.value.slice(start, match.index) });
            const suffix = person ? (/[._-]+$/.exec(token)?.[0] ?? "") : "";
            parts.push({
              type: "link",
              url: person ? `/people/${person.id}` : `/tickets/${ticket!.key}`,
              data: { hProperties: { className: "mention", title: person?.name ?? ticket!.title } },
              children: [{ type: "text", value: person ? `@${person.name}` : token }],
            });
            if (suffix) parts.push({ type: "text", value: suffix });
            start = match.index + token.length;
          }
          parts.push({ type: "text", value: child.value.slice(start) });
          return parts;
        });
      }
      visit(tree as MentionNode);
    };
  }
  return (
    <MarkdownContext.Provider value={{ mentions, documentLabel: t("weblinks.wikiDocument") }}>
      <div className="md-preview markdown-preview">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkFormatting, remarkMentions]}
          rehypePlugins={rehypePlugins}
          urlTransform={safeMarkdownUrl}
          components={markdownComponents}
        >
          {source}
        </ReactMarkdown>
      </div>
    </MarkdownContext.Provider>
  );
}
