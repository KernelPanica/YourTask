import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import ImportedDescription from "../features/tickets/ImportedDescription";

function imported(source: string) {
  return render(
    <I18nProvider locale="en">
      <MemoryRouter>
        <ImportedDescription source={source} />
      </MemoryRouter>
    </I18nProvider>,
  );
}

test("migrated HTML retains numbering, checked state, text, inline Markdown and live links", () => {
  const items = Array.from(
    { length: 21 },
    (_, i) => '<li><input type="checkbox"' + (i % 2 ? "" : " checked") + ">Пункт " + (i + 1) + "</li>",
  ).join("");
  const raw =
    "## План на неделю\n\nМатериал <b>перед **сдачей**</b> и [задача](/tickets/AOS-1).\n\n" +
    '<p><em>Итог</em> <a href="https://example.test/guide">инструкция</a> &amp; этапы:</p>\n<ol start="4">' +
    items +
    "</ol>\n\n" +
    'После <i>запуска</i> сверить <a href="/tickets/AOS-2">оригинал</a>.';
  const { container } = imported(raw);
  expect(container.querySelector("b strong")).toHaveTextContent("сдачей");
  expect(container.querySelector("i")).toHaveTextContent("запуска");
  expect(screen.getByRole("link", { name: "инструкция" })).toHaveAttribute("href", "https://example.test/guide");
  expect(screen.getByRole("link", { name: "задача" })).toHaveAttribute("href", "/tickets/AOS-1");
  expect(screen.getByRole("link", { name: "оригинал" })).toHaveAttribute("href", "/tickets/AOS-2");
  expect(screen.getByRole("list")).toHaveAttribute("start", "4");
  expect(screen.getAllByRole("listitem")).toHaveLength(21);
  expect(screen.getAllByRole("checkbox")).toHaveLength(21);
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(11);
  for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled();
});

test("inert imported display never forwards arbitrary attributes, embeds, active controls or remote images", () => {
  const { container } = imported(
    '<div style="background:red"><script>text()</script><p onclick="text()">Проверка ' +
      '<a href="javascript:void(0)">ссылка</a></p><img src="https://example.test/photo"><iframe></iframe>' +
      '<input name="field" type="text"></div>\n\n\`<b>код</b>\`\n\n[Открыть](https://example.test/ok)',
  );
  expect(container.querySelector("script,iframe,img,input,[style],[onclick]")).toBeNull();
  expect(container.querySelector("code")).toHaveTextContent("<b>код</b>");
  expect(container).toHaveTextContent("Проверка ссылка");
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.test/ok");
});
