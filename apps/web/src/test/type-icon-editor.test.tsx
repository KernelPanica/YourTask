import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";
import { TYPE_ICONS, LEGACY_TYPE_ICONS, type TypeIcon } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { TypeIconEditor } from "../features/setup/TypeIconEditor";
import { ICONS, TypeMark, iconForeground } from "../features/setup/shared";
import { MARK_CATALOG } from "../features/setup/type-icon-catalog";
it("contains all approved glyphs in both styles and retains legacy identifiers", () => {
  expect(MARK_CATALOG).toHaveLength(120);
  expect(new Set(MARK_CATALOG.map((item) => item.id)).size).toBe(120);
  for (const item of MARK_CATALOG) {
    for (const style of ["regular", "filled"]) expect(TYPE_ICONS).toContain(`fluent:${item.id}:${style}`);
    expect(item.paths.every((paths) => paths.length > 0 && paths.every(Boolean))).toBe(true);
  }
  expect(LEGACY_TYPE_ICONS.every((icon) => TYPE_ICONS.includes(icon) && ICONS[icon])).toBe(true);
  expect(iconForeground("#FACC15")).toBe("#000000");
  expect(iconForeground("#123456")).toBe("#FFFFFF");
});
it("searches categories, controls persisted glyph/style and automatic contrast", async () => {
  const user = userEvent.setup();
  function Editor() {
    const [value, setValue] = useState<{ icon: TypeIcon; color: string; iconColor: string | null }>({
      icon: "flag",
      color: "#123456",
      iconColor: null,
    });
    return (
      <>
        <TypeIconEditor {...value} name="Real type" onChange={setValue} />
        <output data-testid="value">{JSON.stringify(value)}</output>
      </>
    );
  }
  render(
    <I18nProvider locale="en">
      <Editor />
    </I18nProvider>,
  );
  await user.type(screen.getByRole("textbox", { name: /Search icons|Поиск значков/ }), "gamepad");
  await user.click(screen.getByRole("radio", { name: /xbox controller|Геймпад/ }));
  expect(screen.getByTestId("value")).toHaveTextContent("fluent:xbox-controller:regular");
  await user.click(screen.getByRole("button", { name: /Filled|Заливка/ }));
  expect(screen.getByTestId("value")).toHaveTextContent("fluent:xbox-controller:filled");
  await user.click(screen.getByRole("radio", { name: "#FACC15" }));
  expect(screen.getByTestId("value")).toHaveTextContent("#FACC15");
  await user.click(screen.getByRole("button", { name: /Automatic|Авто/i }));
  expect(screen.getByTestId("value")).toHaveTextContent('"iconColor":null');
});
it("renders selected Fluent paths and keeps legacy consumers intact", () => {
  const { container, rerender } = render(<TypeMark icon="fluent:bug:filled" color="#123456" />);
  expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 20 20");
  expect(container.querySelector("path")?.getAttribute("d")).toBe(
    MARK_CATALOG.find((item) => item.id === "bug")?.paths[1][0],
  );
  rerender(<TypeMark icon="bug" color="#123456" />);
  expect(container.querySelector("svg")).toBeTruthy();
});

it.each([undefined, null, 42, "unknown-old-glyph", "toString", "fluent:bug:not-a-style"])(
  "keeps the existing fallback for partial or unknown icon %s",
  (icon) => {
    const { container } = render(<TypeMark icon={icon as TypeIcon} color="#123456" />);
    expect(container.querySelector(".type-mark svg")).toBeTruthy();
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 256 256");
  },
);

it.each(LEGACY_TYPE_ICONS)("renders the retained legacy %s registry entry", (icon) => {
  const { container } = render(<TypeMark icon={icon} color="#123456" />);
  expect(ICONS[icon]).toBeDefined();
  expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 256 256");
  expect(container.querySelectorAll("path,rect,circle,polygon,line").length).toBeGreaterThan(0);
});
