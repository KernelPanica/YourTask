import type { MessageKey, useI18n } from "../../i18n";

/** Built-in relationships follow the reader's locale. Keep custom names from the project. */
export function ticketLinkLabel(
  t: ReturnType<typeof useI18n>["t"],
  type: string,
  direction: "in" | "out",
  fallback: string,
) {
  const name = `links.type.${type}.${type === "relates" ? "out" : direction}` as MessageKey;
  const translated = t(name);
  return translated === name ? fallback : translated;
}
