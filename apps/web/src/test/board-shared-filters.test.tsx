import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { BoardSharedFilters } from "../features/boards/BoardSharedFilters";
import { mockApi } from "./utils";

test("the builder keeps unfinished groups open and includes the negation on new conditions", async () => {
  const user = userEvent.setup();
  mockApi({
    "GET /api/v1/boards/board/shared-filters": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/board-filter-catalog": () => ({ status: 200, body: { items: [] } }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <BoardSharedFilters boardId="board" canEdit currentQuery="" onApply={vi.fn()} />
      </I18nProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByText("Управление общими фильтрами"));
  await user.click(screen.getByRole("button", { name: "Конструктор" }));
  await user.click(screen.getByRole("button", { name: "группа" }));
  const group = within(screen.getByRole("group", { name: "Группа условий" }));
  await user.click(group.getByRole("button", { name: "условие" }));
  const form = within(group.getByRole("group", { name: "Условие" }));
  await user.selectOptions(form.getByLabelText("Поле"), "type");
  await user.type(form.getByLabelText("Значение"), "task");
  await user.click(form.getByLabelText("не"));
  await user.click(form.getByRole("button", { name: "Сохранить" }));
  await user.click(group.getByRole("button", { name: "группа" }));
  await user.click(screen.getByRole("button", { name: "Текст" }));
  expect(screen.getByLabelText("Запрос TQL")).toHaveValue("(not type = task)");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("colleagues apply and reset attached filters in one click and cannot edit the catalog", async () => {
  const apply = vi.fn();
  const calls = mockApi({
    "GET /api/v1/boards/board/shared-filters": () => ({
      status: 200,
      body: { items: [{ id: "filter", originBoardId: "board", name: "FT 1", query: 'priority = "high"', version: 1 }] },
    }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (query: string) => (
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <BoardSharedFilters boardId="board" canEdit={false} currentQuery={query} onApply={apply} />
      </I18nProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(view(""));
  await userEvent.click(await screen.findByRole("button", { name: "FT 1" }));
  expect(apply).toHaveBeenLastCalledWith('priority = "high"');
  rerender(view('priority = "high"'));
  expect(screen.getByRole("button", { name: "FT 1" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: "FT 1" }));
  expect(apply).toHaveBeenLastCalledWith("");
  expect(screen.queryByRole("button", { name: "Create shared filter" })).not.toBeInTheDocument();
  expect(calls.every((call) => call.method === "GET")).toBe(true);
});
test("editors explicitly attach a catalog filter; no automatic publication onto another board", async () => {
  let attached = false;
  const calls = mockApi({
    "GET /api/v1/boards/board/shared-filters": () => ({
      status: 200,
      body: { items: attached ? [{ id: "filter", originBoardId: "other", name: "FT 2", query: "", version: 1 }] : [] },
    }),
    "GET /api/v1/board-filter-catalog": () => ({
      status: 200,
      body: { items: [{ id: "filter", originBoardId: "other", name: "FT 2", query: "", version: 1 }] },
    }),
    "POST /api/v1/boards/board/shared-filters/filter": () => {
      attached = true;
      return { status: 200, body: { id: "filter" } };
    },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <BoardSharedFilters boardId="board" canEdit currentQuery="" onApply={vi.fn()} />
      </I18nProvider>
    </QueryClientProvider>,
  );
  await userEvent.click(screen.getByText("Управление общими фильтрами", { exact: true }));
  await screen.findByRole("option", { name: "FT 2" });
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  await userEvent.selectOptions(screen.getByLabelText("Из общего справочника"), "filter");
  await userEvent.click(screen.getByRole("button", { name: "Добавить на доску" }));
  expect(await screen.findByRole("button", { name: "FT 2" })).toBeVisible();
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});
