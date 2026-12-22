import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { MilestonesPanel } from "../features/spaces/MilestonesPanel";
import { MilestoneButton } from "../features/tickets/MilestoneButton";
import { meFixture, mockApi, problem, renderApp, SPACE_RIGHTS } from "./utils";

const item = {
  id: "pin-1",
  ticketKey: "AOS-15",
  title: "First playable build",
  pinnedAt: "2026-12-01T10:00:00Z",
  canManage: true,
};
const base = "/api/v1/spaces/production/milestones";
function mount(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

test("milestones show persisted cards, original link and remove without deleting ticket", async () => {
  let items = [item];
  const calls = mockApi({
    [`GET ${base}`]: () => ({ status: 200, body: { items, canManage: true } }),
    [`DELETE ${base}/AOS-15`]: () => {
      items = [];
      return { status: 204 };
    },
  });
  mount(<MilestonesPanel spaceId="production" />);
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open original ticket" })).toHaveAttribute("href", "/tickets/AOS-15");
  fireEvent.click(screen.getByRole("button", { name: "Remove milestone AOS-15" }));
  expect(await screen.findByText("Your team’s important results will appear here.")).toBeInTheDocument();
  expect(calls.some((call) => call.method === "DELETE" && call.path.includes("/tickets/"))).toBe(false);
});

test("a PM pins a Done ticket and sees its refreshed pinned state", async () => {
  let items: (typeof item)[] = [];
  let payload: unknown;
  mockApi({
    [`GET ${base}?ticketKey=AOS-15`]: () => ({ status: 200, body: { items, canManage: true } }),
    [`POST ${base}`]: (init) => {
      payload = JSON.parse(String(init?.body));
      items = [item];
      return { status: 201, body: item };
    },
  });
  mount(<MilestoneButton done spaceId="production" ticketKey="AOS-15" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Pin to Milestones" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Pin to Milestones" }));
  expect(await screen.findByRole("button", { name: "Remove from Milestones" })).toBeEnabled();
  expect(payload).toEqual({ ticketKey: "AOS-15" });
});

test("someone without planning rights sees a disabled action with explicit permission feedback", async () => {
  mockApi({ [`GET ${base}?ticketKey=AOS-15`]: () => ({ status: 200, body: { items: [], canManage: false } }) });
  mount(<MilestoneButton done spaceId="production" ticketKey="AOS-15" />);
  expect(
    await screen.findByText("Pinning and removing milestones requires permission to manage sprints and milestones."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Pin to Milestones" })).toBeDisabled();
});

test("an existing pin remains removable when the ticket leaves Done", async () => {
  mockApi({ [`GET ${base}?ticketKey=AOS-15`]: () => ({ status: 200, body: { items: [item], canManage: true } }) });
  mount(<MilestoneButton done={false} spaceId="production" ticketKey="AOS-15" />);
  expect(await screen.findByRole("button", { name: "Remove from Milestones" })).toBeEnabled();
});

test("server permission rejection is shown and leaves the card visible", async () => {
  mockApi({
    [`GET ${base}`]: () => ({ status: 200, body: { items: [item], canManage: true } }),
    [`DELETE ${base}/AOS-15`]: () => problem(403, "forbidden"),
  });
  mount(<MilestonesPanel spaceId="production" />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove milestone AOS-15" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "You cannot manage this milestone. Contact the team’s PM.",
  );
  expect(screen.getByText(item.title)).toBeInTheDocument();
});

test("space navigation opens the Milestones tab and marks it current", async () => {
  const space = {
    id: "production",
    slug: "production",
    name: "Production",
    role: "member",
    rights: SPACE_RIGHTS,
    createdAt: "2026-01-01T00:00:00Z",
  };
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [space] } }),
    "GET /api/v1/spaces/production": () => ({ status: 200, body: space }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
    [`GET ${base}`]: () => ({ status: 200, body: { items: [item], canManage: false } }),
  });
  renderApp("/spaces/production", "en");
  const tab = await screen.findByRole("link", { name: "Milestones" });
  fireEvent.click(tab);
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(tab).toHaveAttribute("aria-current", "page");
  expect(tab).toHaveAttribute("href", "/spaces/production?tab=milestones");
});
