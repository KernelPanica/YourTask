interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  data?: { hName?: string };
}

function alternateUrl(raw: string) {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname.includes("."))
      return null;
    return url.href.replace(/\/$/, raw.endsWith("/") ? "/" : "");
  } catch {
    return null;
  }
}

/** Recognize only the editor's inert underline/spoiler tags, keeping other HTML literal. */
export function remarkFormatting(this: { parse(source: string): unknown }) {
  const parse = this.parse.bind(this);
  return (tree: unknown) => {
    function visit(node: MarkdownNode) {
      if (["code", "inlineCode", "link", "linkReference", "image", "imageReference"].includes(node.type)) return;
      if (!node.children) return;
      const result: MarkdownNode[] = [];
      function appendText(value: string) {
        let start = 0;
        for (const match of value.matchAll(/\(([^()[\]\n]{1,512})\)\[([^\[\]\s()]{1,2048})\]/g)) {
          const href = alternateUrl(match[2]!);
          if (!href) continue;
          result.push(
            { type: "text", value: value.slice(start, match.index) },
            { type: "link", url: href, children: [{ type: "text", value: match[1]! }] },
          );
          start = match.index! + match[0].length;
        }
        result.push({ type: "text", value: value.slice(start) });
      }

      for (let index = 0; index < node.children.length; index++) {
        const child = node.children[index]!;
        if (child.type === "html") {
          const details = /^<details>\s*<summary>([^<>]*)<\/summary>\s*([\s\S]*?)<\/details>\s*$/.exec(
            child.value ?? "",
          );
          if (details) {
            const body = (parse(details[2]!) as MarkdownNode).children ?? [];
            const section: MarkdownNode = {
              type: "spoiler",
              data: { hName: "details" },
              children: [
                {
                  type: "spoilerSummary",
                  data: { hName: "summary" },
                  children: [{ type: "text", value: details[1]! }],
                },
                ...body,
              ],
            };
            visit(section);
            result.push(section);
            continue;
          }
          const opening = /^<details>\s*<summary>([^<>]*)<\/summary>\s*$/.exec(child.value ?? "");
          if (opening) {
            const end = node.children.findIndex(
              (item, position) => position > index && item.type === "html" && /^<\/details>\s*$/.test(item.value ?? ""),
            );
            if (end > index) {
              const section: MarkdownNode = {
                type: "spoiler",
                data: { hName: "details" },
                children: [
                  {
                    type: "spoilerSummary",
                    data: { hName: "summary" },
                    children: [{ type: "text", value: opening[1]! }],
                  },
                  ...node.children.slice(index + 1, end),
                ],
              };
              visit(section);
              result.push(section);
              index = end;
              continue;
            }
          }
          if (child.value === "<u>") {
            const end = node.children.findIndex(
              (item, position) => position > index && item.type === "html" && item.value === "</u>",
            );
            if (end > index) {
              const underline: MarkdownNode = {
                type: "underline",
                data: { hName: "u" },
                children: node.children.slice(index + 1, end),
              };
              visit(underline);
              result.push(underline);
              index = end;
              continue;
            }
          }
        }
        // GFM auto-links URLs before this transform. Recombine the exact alternate
        // spelling across those tokens instead of touching links inside code.
        if (child.type === "text" && child.value) {
          const label = /\(([^()[\]\n]{1,512})\)\[$/.exec(child.value);
          const link = node.children[index + 1];
          const suffix = node.children[index + 2];
          const raw =
            link?.children?.length === 1 && link.children[0]?.type === "text" ? link.children[0].value : undefined;
          const url = raw ? alternateUrl(raw) : null;
          if (label && link?.type === "link" && suffix?.type === "text" && suffix.value?.startsWith("]") && url) {
            appendText(child.value.slice(0, label.index));
            result.push({ type: "link", url, children: [{ type: "text", value: label[1]! }] });
            node.children[index + 2] = { ...suffix, value: suffix.value.slice(1) };
            index++;
            continue;
          }
          appendText(child.value);
          continue;
        }
        visit(child);
        result.push(child);
      }
      node.children = result;
    }
    visit(tree as MarkdownNode);
  };
}
