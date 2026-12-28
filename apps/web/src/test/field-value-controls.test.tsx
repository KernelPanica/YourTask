import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { TicketField } from "@yourtask/contracts";
import { ValueEditor } from "../features/setup/fieldValues";
import { I18nProvider } from "../i18n";
vi.mock("../api/hooks", () => ({
  useScales: () => ({ data: { items: [] } }),
  useDimensions: () => ({ data: { items: [] } }),
  usePeople: () => ({ data: { items: [{ id: "person-1", name: "Alex" }] } }),
  useGroups: () => ({ data: { items: [] } }),
}));
const field = (kind: TicketField["kind"]) => ({
  id: "f1",
  key: "field",
  name: "Field",
  kind,
  options: [{ id: "one", label: "One" }],
  multiple: false,
  scaleId: null,
  dimensionId: null,
  system: false,
});
test("ordinary text fields preserve multiline legacy content", () => {
  const onChange = vi.fn();
  render(
    <I18nProvider locale="en">
      <ValueEditor field={field("text")} value={"original\ncontent"} onChange={onChange} />
    </I18nProvider>,
  );
  expect(screen.getByLabelText("Field").tagName).toBe("TEXTAREA");
  expect(screen.getByLabelText("Field")).toHaveValue("original\ncontent");
  fireEvent.change(screen.getByLabelText("Field"), { target: { value: "new\ncontent" } });
  expect(onChange).toHaveBeenCalledWith("new\ncontent");
});
test.each(["date", "person", "list", "estimate"] as const)("keeps %s fields semantic", (kind) => {
  render(
    <I18nProvider locale="en">
      <ValueEditor field={field(kind)} value={null} onChange={vi.fn()} />
    </I18nProvider>,
  );
  const control = screen.getByLabelText("Field");
  if (kind === "date") expect(control).toHaveAttribute("type", "date");
  else expect(control.tagName).toBe("SELECT");
});
