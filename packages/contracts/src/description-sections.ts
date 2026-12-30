import type { FieldValue } from "./ticket-types.js";

type SectionField = { id: string; key: string; name: string; kind: string };

/** A heading must resolve to one text field. Wiki links have a dedicated editor. */
export function eligibleDescriptionFields<T extends SectionField>(
  fields: readonly T[],
  documentIds: readonly string[] = [],
): T[] {
  const documents = new Set(documentIds);
  const text = fields.filter(
    (field) => field.kind === "text" && !documents.has(field.id) && !/[\r\n]/.test(field.name) && field.name.trim(),
  );
  const names = new Map<string, number>();
  for (const field of text) names.set(field.name, (names.get(field.name) ?? 0) + 1);
  return text.filter((field) => names.get(field.name) === 1);
}

/** The template preview and creation share the same Markdown and field ordering. */
export function renderTemplateDescription(
  initial: string,
  values: Readonly<Record<string, FieldValue>>,
  fields: readonly Pick<SectionField, "key" | "name">[],
) {
  let description = initial;
  const sectionValues: Record<string, FieldValue> = {};
  for (const field of fields) {
    const value = readDescriptionSection(description, field.name) || String(values[field.key] ?? "");
    description = writeDescriptionSection(description, field.name, value);
    if (value) sectionValues[field.key] = value;
  }
  return {
    description,
    sectionValues,
    descriptionSections: Object.fromEntries(fields.map((field) => [field.key, field.name])),
  };
}

/** A Markdown example may contain its own pseudo-headings, including the field name. */
function sectionRange(lines: string[], heading: string) {
  let start = -1;
  let fence = "";
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = "";
      continue;
    }
    if (marker && (marker[1]![0] !== "`" || !marker[2]!.includes("`"))) {
      fence = marker[1]!;
      continue;
    }
    const title = /^ {0,3}(#{1,2})[ \t]+(.*)$/.exec(line);
    if (!title) continue;
    if (start >= 0) return { start, end: index };
    if (title[1] === "##" && title[2]!.trim() === heading) start = index;
  }
  return start < 0 ? null : { start, end: lines.length };
}

/** Template headings are stored per new ticket so later field renames do not lose section contents. */
export function readDescriptionSection(description: string, heading: string): string | null {
  const lines = description.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return null;
  const { start, end } = range;
  return lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
}
/** Render the remaining prose when template fields are displayed separately.
 * Keep manually edited sections when their stored value differs. */
export function descriptionWithoutFields(
  description: string,
  rendered: readonly { heading: string; text: string }[],
): string {
  const lines = description.split(/\r?\n/);
  for (const { heading, text } of rendered) {
    const range = sectionRange(lines, heading);
    if (!range) continue;
    if (
      lines
        .slice(range.start + 1, range.end)
        .join("\n")
        .trim() === text.trim()
    )
      lines.splice(range.start, range.end - range.start);
  }
  return lines.join("\n").trim();
}

export function writeDescriptionSection(description: string, heading: string, value: string): string {
  const lines = description.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return `${description.trimEnd()}\n\n## ${heading}\n\n${value}`.trim();
  const { start, end } = range;
  return [...lines.slice(0, start), `## ${heading}`, "", value, "", ...lines.slice(end)].join("\n").trim();
}
