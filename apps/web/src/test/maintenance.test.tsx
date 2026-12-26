import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { api } from "../api/client";
import { MaintenanceGate } from "../features/maintenance/MaintenanceGate";
import { I18nProvider } from "../i18n";
import { maintenanceMessage } from "@yourworkspace/client/maintenance";
import { meFixture, mockApi, renderApp } from "./utils";

const normal = { enabled: false, manual: false, backup: false, canManage: false, message: maintenanceMessage };
const initialBackup = {
  enabled: true,
  hourUtc: 2,
  retentionDays: 30,
  configured: true,
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  nextRunAt: null,
  destinationLabel: "Backup storage",
};

function CachedTicket() {
  const query = useQuery({
    queryKey: ["tickets", "AOS-1"],
    queryFn: () => api<{ title: string }>("/api/v1/tickets/AOS-1"),
    staleTime: Infinity,
  });
  return (
    <div>
      {query.data?.title}
      <button
        onClick={() => {
          void api("/api/v1/tickets/AOS-1", { method: "PATCH" }).catch(() => undefined);
        }}
      >
        Edit ticket
      </button>
    </div>
  );
}

function mountCached() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["tickets", "AOS-1"], { title: "Cached private ticket" });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <MaintenanceGate>
            <CachedTicket />
          </MaintenanceGate>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return client;
}

test("an already-open cached ticket is replaced on polling and refetched after maintenance ends", async () => {
  let status = { ...normal };
  let fail = false;
  const calls = mockApi({
    "GET /api/v1/maintenance": () =>
      fail ? { status: 500, body: { code: "internal_error" } } : { status: 200, body: status },
    "GET /api/v1/tickets/AOS-1": () => ({ status: 200, body: { title: "Fresh ticket after maintenance" } }),
  });
  const client = mountCached();
  expect(await screen.findByText("Cached private ticket")).toBeInTheDocument();
  status = { ...normal, enabled: true, backup: true };
  expect(await screen.findByText(maintenanceMessage, {}, { timeout: 3500 })).toBeInTheDocument();
  expect(screen.queryByText("Cached private ticket")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit ticket" })).not.toBeInTheDocument();
  expect(client.getQueryData(["tickets", "AOS-1"])).toBeUndefined();
  fail = true;
  await waitFor(
    () => expect(calls.filter((call) => call.path === "/api/v1/maintenance").length).toBeGreaterThanOrEqual(3),
    { timeout: 3500 },
  );
  expect(screen.getByText(maintenanceMessage)).toBeInTheDocument();
  expect(screen.queryByText("Cached private ticket")).not.toBeInTheDocument();
  fail = false;
  status = { ...normal };
  expect(await screen.findByText("Fresh ticket after maintenance", {}, { timeout: 3500 })).toBeInTheDocument();
  expect(screen.queryByText("Cached private ticket")).not.toBeInTheDocument();
}, 10000);

test("a maintenance API response immediately removes cached product UI before the next poll", async () => {
  let enabled = false;
  mockApi({
    "GET /api/v1/maintenance": () => ({ status: 200, body: { ...normal, enabled } }),
    "PATCH /api/v1/tickets/AOS-1": () => {
      enabled = true;
      return { status: 503, body: { code: "maintenance", title: maintenanceMessage } };
    },
  });
  const client = mountCached();
  expect(await screen.findByText("Cached private ticket")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit ticket" }));
  await waitFor(() => expect(client.getQueryData(["tickets", "AOS-1"])).toBeUndefined());
  expect(await screen.findByText(maintenanceMessage)).toBeInTheDocument();
  expect(screen.queryByText("Cached private ticket")).not.toBeInTheDocument();
});

test("a cold ordinary client in maintenance sees only the exact shared message", async () => {
  const calls = mockApi({
    "GET /api/v1/maintenance": () => ({ status: 200, body: { ...normal, enabled: true, manual: true } }),
  });
  renderApp("/tickets/AOS-1", "ru");
  expect(await screen.findByText("Please stand by, the server is on maintenance")).toBeInTheDocument();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  expect(calls.some((call) => call.path === "/api/v1/me" || call.path.includes("/tickets/"))).toBe(false);
});

test("a site administrator can enable maintenance, retain backup access, and disable it afterward", async () => {
  let status = { ...normal, canManage: true };
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en", "superadmin") }),
    "GET /api/v1/maintenance": () => ({ status: 200, body: status }),
    "PATCH /api/v1/admin/maintenance": (init) => {
      const { enabled } = JSON.parse(String(init?.body)) as { enabled: boolean };
      status = { ...status, manual: enabled, enabled: enabled || status.backup };
      return { status: 200, body: status };
    },
    "GET /api/v1/admin/backup": () => ({ status: 200, body: initialBackup }),
    "POST /api/v1/admin/backup/run": () => ({ status: 202, body: { ...initialBackup, running: true } }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
  });
  renderApp("/settings/maintenance", "en");
  fireEvent.click(await screen.findByRole("button", { name: "Turn maintenance on" }));
  expect(await screen.findByText(maintenanceMessage)).toBeInTheDocument();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Back up now" }));
  expect(await screen.findByText("Backup in progress. Status updates automatically.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Turn maintenance off" }));
  await waitFor(() => expect(screen.queryByText(maintenanceMessage)).not.toBeInTheDocument());
  expect(await screen.findByRole("navigation", { name: "Navigation" })).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Maintenance", level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Back up now" })).not.toBeInTheDocument();
  expect(
    calls
      .filter((call) => call.path === "/api/v1/admin/maintenance")
      .map((call) => JSON.parse(String(call.init?.body))),
  ).toEqual([{ enabled: true }, { enabled: false }]);
});

test("turning manual maintenance off cannot remove an automatic backup hold", async () => {
  let status = { ...normal, canManage: true, enabled: true, manual: true, backup: true };
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en", "superadmin") }),
    "GET /api/v1/maintenance": () => ({ status: 200, body: status }),
    "PATCH /api/v1/admin/maintenance": () => {
      status = { ...status, manual: false };
      return { status: 200, body: status };
    },
    "GET /api/v1/admin/backup": () => ({ status: 200, body: { ...initialBackup, running: true } }),
  });
  renderApp("/tickets/AOS-1", "en");
  fireEvent.click(await screen.findByRole("button", { name: "Turn maintenance off" }));
  expect(await screen.findByRole("button", { name: "Turn maintenance on" })).toBeInTheDocument();
  expect(screen.getByText(maintenanceMessage)).toBeInTheDocument();
  expect(screen.getByText(/Maintenance stays on until it finishes/)).toBeInTheDocument();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
});

test("maintenance keeps administrator sign-in reachable without loading product data", async () => {
  const calls = mockApi({
    "GET /api/v1/maintenance": () => ({ status: 200, body: { ...normal, enabled: true, manual: true } }),
    "GET /api/v1/auth/config": () => ({ status: 200, body: { provider: "yourspace" } }),
  });
  renderApp("/login?returnTo=%2Fsettings%2Fbackup", "en");
  expect(await screen.findByRole("link", { name: "Sign in with YourSpace" })).toHaveAttribute(
    "href",
    "/api/v1/auth/login?returnTo=%2Fsettings%2Fbackup",
  );
  expect(screen.getByText(maintenanceMessage)).toBeInTheDocument();
  expect(calls.some((call) => call.path === "/api/v1/me" || call.path.includes("/tickets/"))).toBe(false);
});
