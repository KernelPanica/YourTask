import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { SpaceLifecyclePanel } from "../features/spaces/SpaceLifecyclePanel";
import { mockApi } from "./utils";
const inventory = {
  space: { id: "source", name: "Disposable source", slug: "source" },
  state: "active",
  version: 0,
  tickets: 0,
  liveTickets: 0,
  closedTickets: 0,
  archivedTickets: 0,
  trashedTickets: 0,
  redirects: 0,
  dependencies: [{ kind: "boards", count: 2, resolution: "retain_inactive" }],
  enabledAutomations: 0,
  blockers: [],
  externalBacklinksChecked: false,
  physicalDeletion: false,
  retainedIdentity: true,
};
function view(restoring = false) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <SpaceLifecyclePanel spaceId="source" restoring={restoring} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
test("deletion requires explicit dependency dispositions, a reviewed plan and exact name/count; changed draft cannot reuse it", async () => {
  const calls = mockApi({
    "GET /api/v1/spaces/source/lifecycle/history": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/spaces/source/lifecycle": () => ({ status: 200, body: inventory }),
    "POST /api/v1/spaces/source/lifecycle/preview": () => ({
      status: 200,
      body: {
        id: "plan",
        kind: "delete",
        inventory,
        expectedName: inventory.space.name,
        expectedCount: 0,
        expiresAt: "2026-12-27T23:59:00Z",
      },
    }),
    "POST /api/v1/space-lifecycle-plans/plan/cancel": () => ({ status: 200, body: { state: "cancelled" } }),
  });
  view();
  await userEvent.click(screen.getByRole("button", { name: "Inspect remaining work and dependencies" }));
  await screen.findByText("Boards (views): 2");
  const preview = screen.getByRole("button", { name: "Preview separate action" });
  expect(preview).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Reason"), "Synthetic review");
  await userEvent.click(screen.getByLabelText("Boards (views): 2"));
  await userEvent.click(
    screen.getByLabelText(
      "External references are retained; remote availability and Wiki permissions are not verified here.",
    ),
  );
  await userEvent.click(preview);
  const confirm = await screen.findByRole("button", { name: "Confirm space deletion" });
  expect(confirm).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Enter the exact space name"), inventory.space.name);
  expect(confirm).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Enter the reviewed issue count"), "0");
  expect(confirm).toBeEnabled();
  await userEvent.type(screen.getByLabelText("Reason"), " changed");
  expect(screen.queryByRole("button", { name: "Confirm space deletion" })).not.toBeInTheDocument();
  expect(calls.some((c) => c.path.endsWith("/confirm"))).toBe(false);
  await userEvent.click(preview);
  await screen.findByRole("button", { name: "Cancel plan" });
  await userEvent.click(screen.getByRole("button", { name: "Cancel plan" }));
  expect(calls.filter((c) => c.path.endsWith("/cancel"))).toHaveLength(1);
});
test("recovery makes resuming previously enabled rules an explicit choice", async () => {
  mockApi({
    "GET /api/v1/spaces/source/lifecycle/history": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/spaces/source/lifecycle": () => ({
      status: 200,
      body: { ...inventory, state: "deleted", enabledAutomations: 1 },
    }),
  });
  view(true);
  await userEvent.click(screen.getByRole("button", { name: "Inspect remaining work and dependencies" }));
  await screen.findByText("Boards (views): 2");
  await userEvent.type(screen.getByLabelText("Reason"), "Synthetic recovery");
  await userEvent.click(screen.getByLabelText("Boards (views): 2"));
  await userEvent.click(
    screen.getByLabelText(
      "External references are retained; remote availability and Wiki permissions are not verified here.",
    ),
  );
  const preview = screen.getByRole("button", { name: "Preview separate action" });
  expect(preview).toBeDisabled();
  await userEvent.click(screen.getByLabelText("Allow previously enabled rules to resume: 1."));
  expect(preview).toBeEnabled();
});
