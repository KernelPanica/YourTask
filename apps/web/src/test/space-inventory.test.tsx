import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { SpaceDeletionInventory } from "../features/spaces/SpaceDeletionInventory";
import { mockApi } from "./utils";
test("space inventory is read-only until explicit review and a source change cannot reuse its old confirmation", async () => {
  const inventory = {
    space: { id: "source", name: "Source", slug: "source" },
    state: "active",
    tickets: 0,
    liveTickets: 0,
    closedTickets: 0,
    archivedTickets: 0,
    trashedTickets: 0,
    redirects: 0,
    dependencies: [],
    enabledAutomations: 0,
    blockers: [],
  };
  const calls = mockApi({
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/spaces/source/lifecycle": () => ({ status: 200, body: inventory }),
    "GET /api/v1/spaces/source/lifecycle/history": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/spaces/third/lifecycle": () => ({
      status: 200,
      body: { ...inventory, space: { id: "third", name: "Third", slug: "third" } },
    }),
    "GET /api/v1/spaces/third/lifecycle/history": () => ({ status: 200, body: { items: [] } }),
    "POST /api/v1/spaces/source/lifecycle/preview": () => ({
      status: 200,
      body: {
        id: "old-source-plan",
        inventory,
        expectedName: "Source",
        expectedCount: 0,
        expiresAt: "2026-12-27T23:59:00Z",
      },
    }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (id: string) => (
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <SpaceDeletionInventory spaceId={id} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(view("source"));
  await userEvent.click(screen.getByRole("button", { name: "Inspect remaining work and dependencies" }));
  await screen.findByText("Source");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
  await userEvent.click(
    screen.getByLabelText(
      "External references are retained; remote availability and Wiki permissions are not verified here.",
    ),
  );
  await userEvent.type(screen.getByLabelText("Reason"), "Synthetic review");
  await userEvent.click(screen.getByRole("button", { name: "Preview separate action" }));
  await screen.findByRole("button", { name: "Confirm space deletion" });
  rerender(view("third"));
  expect(screen.queryByRole("button", { name: "Confirm space deletion" })).not.toBeInTheDocument();
  expect(calls.some((c) => c.path.endsWith("/confirm"))).toBe(false);
});
