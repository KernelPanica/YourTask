import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { SprintPanel } from "../features/boards/SprintPanel";
import { mockApi } from "./utils";
const base = "/api/v1/boards/board-1/sprints";
const ticket = { id: "ticket-1", key: "YT-1", title: "Release work", statusName: "Doing", category: "doing" };
const sprint = {
  id: "sprint-1",
  name: "Release",
  goal: "Ship",
  startDate: "2026-12-01",
  endDate: "2026-12-14",
  state: "active",
  tickets: [ticket],
};
function mount(canManage: boolean, change = vi.fn()) {
  mockApi({
    [`GET ${base}?include=none`]: () => ({ status: 200, body: { items: [{ ...sprint, tickets: [] }], canManage } }),
    [`GET ${base}?include=sprint-1`]: () => ({ status: 200, body: { items: [sprint], canManage } }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <I18nProvider locale="en">
          <SprintPanel boardId="board-1" onFilterChange={change} />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return change;
}
test("sprint selection filters board tasks and viewers see no PM controls", async () => {
  const change = mount(false);
  const select = await screen.findByRole("combobox", { name: "Sprint" });
  fireEvent.change(select, { target: { value: sprint.id } });
  expect(await screen.findByRole("link", { name: "YT-1" })).toHaveAttribute("href", "/tickets/YT-1");
  await waitFor(() => expect(change).toHaveBeenLastCalledWith([ticket.id]));
  expect(screen.queryByRole("button", { name: "Create sprint" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Close sprint" })).not.toBeInTheDocument();
  fireEvent.change(select, { target: { value: "" } });
  await waitFor(() => expect(change).toHaveBeenLastCalledWith(null));
});
test("PM can return checked unfinished tasks to backlog without a target", async () => {
  mount(true);
  fireEvent.change(await screen.findByRole("combobox", { name: "Sprint" }), { target: { value: sprint.id } });
  fireEvent.click(await screen.findByRole("button", { name: "Close sprint" }));
  expect(screen.getByRole("button", { name: "Confirm close" })).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "YT-1 Release work" }));
  expect(screen.getByRole("button", { name: "Confirm close" })).toBeEnabled();
});
