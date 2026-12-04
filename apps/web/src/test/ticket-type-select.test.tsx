import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TicketTypeSelect } from "../features/tickets/TicketTypeSelect";

it("shows configured icons and commits a keyboard selection only on confirmation", async () => {
  const change = vi.fn();
  const user = userEvent.setup();
  render(
    <TicketTypeSelect
      label="Тип"
      types={[
        { id: "task", name: "Задача", icon: "check-square", color: "#2563eb", iconColor: null },
        { id: "bug", name: "Баг", icon: "bug", color: "#dc2626", iconColor: null },
      ]}
      value="task"
      onChange={change}
    />,
  );
  const trigger = screen.getByRole("combobox", { name: "Тип" });
  await user.click(trigger);
  const bug = within(screen.getByRole("listbox")).getByRole("option", { name: "Баг" });
  expect(bug.querySelector(".type-mark svg")).toBeTruthy();
  await user.keyboard("{ArrowDown}{Escape}");
  expect(change).not.toHaveBeenCalled();
  await user.keyboard("{Enter}{End}{Enter}");
  expect(change).toHaveBeenCalledWith("bug");
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole("listbox")).toBeNull();
});
