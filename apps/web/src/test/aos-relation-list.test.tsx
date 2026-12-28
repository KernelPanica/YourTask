import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { RelationList } from "../features/tickets/RelationList";
import { TicketProperty } from "../features/tickets/TicketDetailControls";

test("inline owner selection does not expose an editor to a read-only viewer", () => {
  const field = (
    <select aria-label="Owner team">
      <option>FT1</option>
    </select>
  );
  const { rerender } = render(
    <TicketProperty label="Owner" value="FT1" editable inline>
      {field}
    </TicketProperty>,
  );
  expect(screen.getByRole("combobox", { name: "Owner team" })).toBeVisible();
  expect(screen.getByText("Owner", { exact: true })).toBeVisible();
  rerender(
    <TicketProperty label="Owner" value="FT1" editable={false} inline>
      {field}
    </TicketProperty>,
  );
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.getByText("FT1")).toBeVisible();
});
test("21 relations collapse after five and keyboard disclosure searches all visible items", async () => {
  const items = Array.from({ length: 21 }, (_, i) => ({ key: `AOS-${i + 1}`, title: `Synthetic child ${i + 1}` }));
  render(
    <I18nProvider locale="en">
      <RelationList
        items={items}
        label="Children"
        searchText={(item) => `${item.key} ${item.title}`}
        render={(item) => (
          <li key={item.key}>
            {item.key} {item.title}
          </li>
        )}
      />
    </I18nProvider>,
  );
  const list = screen.getByRole("list", { name: "Children" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(5);
  const toggle = screen.getByRole("button", { name: "Show all (21)" });
  toggle.focus();
  await userEvent.keyboard("{Enter}");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(within(list).getAllByRole("listitem")).toHaveLength(21);
  await userEvent.type(screen.getByLabelText("Search: Children"), "child 21");
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  expect(list).toHaveTextContent("AOS-21");
  await userEvent.click(screen.getByRole("button", { name: "Show first 5" }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(5);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});
