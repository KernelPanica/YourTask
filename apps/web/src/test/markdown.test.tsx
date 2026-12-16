import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { MarkdownPreview, type MarkdownMentions } from "../features/setup/shared";

function preview(source: string, mentions?: MarkdownMentions) {
  return render(
    <I18nProvider locale="en">
      <MemoryRouter>
        <MarkdownPreview source={source} {...(mentions ? { mentions } : {})} />
      </MemoryRouter>
    </I18nProvider>,
  );
}

describe("Markdown descriptions", () => {
  test("renders conventional Markdown and GFM instead of literal formatting", () => {
    const { container } = preview(
      "## Heading\n\n*emphasis* **strong** ~~removed~~ and `inline code`\n\n```js\nconst value = '<script>';\n```\n\n- outer\n  - inner\n\n- [x] Finished\n- [ ] Pending\n\n| Name | Value |\n| --- | --- |\n| item | 42 |",
    );
    expect(screen.getByRole("heading", { name: "Heading" })).toBeInTheDocument();
    expect(container.querySelector("em")).toHaveTextContent("emphasis");
    expect(container.querySelector("del")).toHaveTextContent("removed");
    expect(container.querySelector("pre code")).toHaveTextContent("const value = '<script>';");
    expect(container.querySelector("li ul li")).toHaveTextContent("inner");
    expect(screen.getByRole("table")).toHaveTextContent("item42");
    expect(screen.getAllByRole("checkbox").map((item) => (item as HTMLInputElement).checked)).toEqual([true, false]);
    expect(screen.getAllByRole("checkbox").every((item) => (item as HTMLInputElement).disabled)).toBe(true);
    expect(container.firstChild).toHaveClass("markdown-preview");
  });

  test("renders underline, spoiler and alternate links while preserving code and ACL media", () => {
    const { container } = preview(
      "<u>underlined **bold**</u> (пример)[example.com] (secure)[https://example.com/path]\n\n<details>\n<summary>Hidden details</summary>\n\nSecret **text** and @anna\n\n</details>\n\n`(plain)[example.com] <u>literal</u>`\n\n![photo](/api/v1/attachments/image)",
      {
        people: [{ login: "anna", id: "u1", name: "Anna" }],
        tickets: [],
        attachments: [{ url: "/api/v1/attachments/image", name: "photo", group: "image" }],
      },
    );
    expect(container.querySelector("u strong")).toHaveTextContent("bold");
    expect(container.querySelector("details summary")).toHaveTextContent("Hidden details");
    expect(container.querySelector("details strong")).toHaveTextContent("text");
    expect(container.querySelector("details a")).toHaveAttribute("href", "/people/u1");
    expect(screen.getByRole("link", { name: "пример" })).toHaveAttribute("href", "https://example.com");
    expect(screen.getByRole("link", { name: "secure" })).toHaveAttribute("href", "https://example.com/path");
    expect(container.querySelector("code")).toHaveTextContent("(plain)[example.com] <u>literal</u>");
    expect(container.querySelector("code a, code u")).toBeNull();
    expect(screen.getByRole("img", { name: "photo" })).toBeVisible();
  });

  test("does not activate attributes on formatting tags or executable alternate links", () => {
    const { container } = preview(
      '<u onclick="evil()">literal</u>\n\n<details onclick="evil()"><summary>literal</summary>content</details>\n\n(unsafe)[javascript:alert]',
    );
    expect(container.querySelector("u, details, [onclick], a")).toBeNull();
  });

  test("keeps unsafe HTML, links and remote images inert", () => {
    const { container } = preview(
      "<script>window.hacked = true</script>\n\n[unsafe](javascript:alert%281%29) [protocol](//evil.test) [backslash](/\\evil.test)\n\n![remote](https://evil.test/pixel.png) ![unknown](/api/v1/attachments/unknown)",
    );
    expect(container.querySelector("script, img, video, a")).toBeNull();
    expect(screen.getByText(/<script>/)).toBeInTheDocument();
    expect(screen.getByText("unsafe")).toBeInTheDocument();
    expect(screen.getByText("remote")).toBeInTheDocument();
  });

  test("preserves permission-aware mentions, documents and attachment media without linking code", () => {
    const { container } = preview(
      "@anna **AOS-7** @hidden AOS-8 `@anna AOS-7`\n\n```\n@anna AOS-7\n```\n\n[old](https://wiki.test/allowed) [secret](https://wiki.test/denied)\n\n![photo](/api/v1/attachments/image) ![clip](/api/v1/attachments/video)",
      {
        people: [{ login: "anna", id: "u1", name: "Anna" }],
        tickets: [{ key: "AOS-7", title: "Allowed ticket", statusName: null }],
        documents: [
          { url: "https://wiki.test/allowed", title: "Live title" },
          { url: "https://wiki.test/denied", title: null },
        ],
        attachments: [
          { url: "/api/v1/attachments/image", name: "photo", group: "image" },
          { url: "/api/v1/attachments/video", name: "clip", group: "video" },
        ],
      },
    );
    expect(screen.getByRole("link", { name: "@Anna" })).toHaveAttribute("href", "/people/u1");
    expect(screen.getByRole("link", { name: "AOS-7" })).toHaveAttribute("href", "/tickets/AOS-7");
    expect(screen.getByRole("link", { name: "Live title" })).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(screen.queryByRole("link", { name: "secret" })).not.toBeInTheDocument();
    expect(container.querySelector("code a")).toBeNull();
    expect(screen.getByRole("img", { name: "photo" })).toHaveAttribute("loading", "lazy");
    expect(container.querySelector("video")).toHaveAttribute("controls");
    expect(container.querySelectorAll("a.mention")).toHaveLength(2);
  });
});
