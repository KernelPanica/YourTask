import type { Element, ElementContent, Properties, Root, RootContent } from "hast";
import { parseFragment, serializeOuter, type DefaultTreeAdapterTypes as Html } from "parse5";
import { MarkdownPreview, type PreviewProps } from "../setup/shared";

// Keep imported source byte-for-byte in the ticket and its editor. Reconstruct
// only inert display nodes. No import attribute is spread into React props.
const inline = new Set(["a", "b", "strong", "em", "i", "s", "del", "u", "sub", "sup", "mark", "span", "code", "kbd"]);
const blocks = new Set([
  "p",
  "div",
  "br",
  "hr",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "input",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

function displayNode(node: Html.Element): Element | null {
  const name = node.tagName;
  if (!inline.has(name) && !blocks.has(name)) return null;
  const attr = (key: string) => node.attrs.find((attribute) => attribute.name === key)?.value;
  const properties: Properties = {};
  if (name === "input") {
    if (attr("type")?.toLowerCase() !== "checkbox") return null;
    Object.assign(properties, { type: "checkbox", checked: attr("checked") !== undefined, disabled: true });
  }
  if (name === "a" && attr("href")) properties.href = attr("href"); // same urlTransform as Markdown
  const numeric = name === "ol" ? "start" : name === "li" ? "value" : null;
  if (numeric && /^-?\d{1,9}$/.test(attr(numeric) ?? "")) properties[numeric] = String(Number(attr(numeric)));
  const tagName = /^h[1-6]$/.test(name) ? "h" + Math.min(Number(name[1]) + 1, 6) : name;
  return { type: "element", tagName, properties, children: [] };
}

function convert(node: Html.ChildNode, depth: number): ElementContent {
  if ("value" in node) return { type: "text", value: node.value };
  if (!("tagName" in node)) return { type: "text", value: "" };
  const display = displayNode(node);
  if (!display || depth > 40) return { type: "text", value: serializeOuter(node) };
  display.children = node.childNodes.map((child) => convert(child, depth + 1));
  return display;
}

/** Markdown can produce one raw block or several inline opening/closing
 * tokens interleaved with formatted text. Both keep the original GFM nodes. */
function importedFormatting() {
  return (root: Root) => {
    function visit(children: RootContent[]): RootContent[] {
      const result: RootContent[] = [];
      const stack: Element[] = [];
      for (const child of children) {
        const output = (stack.at(-1)?.children ?? result) as RootContent[];
        if (child.type !== "raw") {
          if (child.type === "element") child.children = visit(child.children) as ElementContent[];
          output.push(child);
          continue;
        }
        const raw = child.value;
        const closing = /^<\/([a-z]+)\s*>$/i.exec(raw)?.[1]?.toLowerCase();
        if (closing && stack.at(-1)?.tagName === closing) {
          stack.pop();
          continue;
        }
        const opening = /^<([a-z]+)(?:\s+[^<>]*)?>$/i.exec(raw)?.[1]?.toLowerCase();
        const fragment = parseFragment(raw);
        if (opening && inline.has(opening) && stack.length < 40) {
          const first = fragment.childNodes[0];
          const element = first && "tagName" in first ? displayNode(first) : null;
          if (element && element.tagName === opening) {
            output.push(element);
            stack.push(element);
            continue;
          }
        }
        if (fragment.childNodes.length === 0) output.push({ type: "text", value: raw });
        else for (const item of fragment.childNodes) output.push(convert(item, 0));
      }
      return result;
    }
    root.children = visit(root.children);
  };
}

export default function ImportedDescription(props: PreviewProps) {
  return <MarkdownPreview {...props} rehypePlugins={[importedFormatting]} />;
}
