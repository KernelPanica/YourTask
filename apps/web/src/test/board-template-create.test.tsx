import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { BoardsPage } from "../features/boards/BoardsPage";
import { I18nProvider } from "../i18n";
import { meFixture, mockApi, renderApp } from "./utils";

for (const personal of [true, false]) {
  test(`template destination is ${personal ? "personal without writable spaces" : "an authorized space"}`, async () => {
    const calls = mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: {
          items: [
            { id: "source", name: "Read-only source", rights: ["view"] },
            ...(!personal ? [{ id: "target", name: "Writable target", rights: ["view", "boards_space"] }] : []),
          ],
        },
      }),
      "GET /api/v1/board-templates": () => ({
        status: 200,
        body: {
          items: [{ id: "template", name: "Visible template", spaceId: "source", version: 3, parameterKind: null }],
        },
      }),
      "POST /api/v1/board-templates/template/instantiate": () => ({ status: 201, body: { id: "created" } }),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider locale="en">
          <MemoryRouter>
            <BoardsPage />
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
    const heading = await screen.findByRole("heading", { name: "New board from template" });
    const form = heading.closest("form")!;
    await screen.findByRole("option", { name: "Visible template · v3" });
    const owner = within(form).getByLabelText("Owner");
    expect(within(owner).queryByRole("option", { name: "Read-only source" })).not.toBeInTheDocument();
    expect(owner).toHaveValue("");
    if (!personal) fireEvent.change(owner, { target: { value: "target" } });
    fireEvent.change(within(form).getByLabelText("Template"), { target: { value: "template" } });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "My board" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const submitted = calls.find((call) => call.method === "POST")!;
    expect(JSON.parse(String(submitted.init?.body))).toMatchObject({
      name: "My board",
      spaceId: personal ? null : "target",
      version: 3,
    });
    client.clear();
  });
}

test("person preview lists boards without mounting either creation form", async () => {
  const calls = mockApi({
    "GET /api/v1/me": () => ({
      status: 200,
      body: { ...meFixture("en"), lens: { kind: "person", id: "u2", name: "Anna", show: false } },
    }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards": () => ({
      status: 200,
      body: {
        items: [{ id: "b1", name: "Studio", kind: "custom", owner: { kind: "person", personId: "u2" }, query: "" }],
      },
    }),
  });
  renderApp("/boards", "en");
  const main = within(await screen.findByRole("main"));
  expect(await main.findByRole("link", { name: "Studio" })).toHaveAttribute("href", "/boards/b1");
  expect(main.queryByRole("heading", { name: "New board" })).toBeNull();
  expect(main.queryByRole("heading", { name: "New board from template" })).toBeNull();
  expect(calls.some((call) => call.path.startsWith("/api/v1/board-templates"))).toBe(false);
});
