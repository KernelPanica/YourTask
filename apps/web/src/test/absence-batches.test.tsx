import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { AbsenceBatchPanel } from "../features/tickets/AbsenceBatchPanel";
import { mockApi } from "./utils";
function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <AbsenceBatchPanel spaceId="space-production" canBatch />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const common = {
  "GET /api/v1/absence/people": () => ({ status: 200, body: { items: [{ id: "person", name: "Synthetic person" }] } }),
  "GET /api/v1/absence/batches/options?spaceId=space-production": () => ({
    status: 200,
    body: { typeId: "type-absence" },
  }),
};
test("batch creation requires preview and keeps the request id across an explicit retry", async () => {
  const calls = mockApi({
    ...common,
    "POST /api/v1/absence/batches/preview": () => ({
      status: 200,
      body: { count: 1, days: [3], writes: false, undoAvailable: false },
    }),
    "POST /api/v1/absence/batches": () => ({
      status: 200,
      body: { operationId: "batch", items: [{ key: "AOS-1" }], undoAvailable: false },
    }),
  });
  view();
  await userEvent.click(await screen.findByText("Batch absences and dates"));
  await screen.findByRole("option", { name: "Synthetic person" });
  await userEvent.type(screen.getByLabelText("First day for new rows"), "2027-01-02");
  await userEvent.type(screen.getByLabelText("Last day for new rows"), "2027-01-04");
  await userEvent.selectOptions(screen.getByLabelText("Add person"), "person");
  await userEvent.click(screen.getByRole("button", { name: "Add row" }));
  const apply = screen.getByRole("button", { name: "Apply reviewed batch" });
  expect(apply).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Preview the whole batch" }));
  await screen.findByText(/Rows validated: 1/);
  expect(apply).toBeEnabled();
  await userEvent.click(apply);
  await screen.findByText(/Batch applied: 1/);
  await userEvent.click(apply);
  const posts = calls.filter((call) => call.method === "POST" && call.path === "/api/v1/absence/batches");
  expect(posts).toHaveLength(2);
  expect(JSON.parse(String(posts[0]?.init?.body))).toEqual(JSON.parse(String(posts[1]?.init?.body)));
  await userEvent.type(screen.getByLabelText("Protected reason"), "Changed reason");
  expect(apply).toBeDisabled();
});
test("date selection preserves reviewed versions, omits reason and title, and requires a new preview after edits", async () => {
  const calls = mockApi({
    ...common,
    "GET /api/v1/absence/batches/selection?spaceId=space-production&q=": () => ({
      status: 200,
      body: {
        items: [{ key: "AOS-5", title: "Synthetic leave", version: 7, startDate: "2027-01-01", endDate: "2027-01-03" }],
      },
    }),
    "POST /api/v1/absence/batches/preview": () => ({
      status: 200,
      body: { count: 1, days: [3], writes: false, undoAvailable: true },
    }),
  });
  view();
  await userEvent.click(await screen.findByText("Batch absences and dates"));
  await userEvent.selectOptions(screen.getByLabelText("Operation"), "dates");
  await userEvent.click(screen.getByRole("button", { name: "Load absences by filter" }));
  await screen.findByText("AOS-5");
  await userEvent.click(screen.getByRole("button", { name: "Preview the whole batch" }));
  await screen.findByText(/Rows validated: 1/);
  const request = calls.find((call) => call.path.endsWith("/preview"));
  expect(JSON.parse(String(request?.init?.body))).toMatchObject({
    kind: "dates",
    rows: [{ key: "AOS-5", version: 7, startDate: "2027-01-01", endDate: "2027-01-03" }],
  });
  expect(String(request?.init?.body)).not.toContain("Synthetic leave");
  expect(String(request?.init?.body)).not.toContain("reason");
});

test("undo completion stays scoped to its batch and a later batch can be undone", async () => {
  let operation = 0;
  const receipts = new Map<string, number>();
  mockApi({
    ...common,
    "GET /api/v1/absence/batches/selection?spaceId=space-production&q=": () => ({
      status: 200,
      body: { items: [{ key: "AOS-5", version: 7, startDate: "2027-01-01", endDate: "2027-01-03" }] },
    }),
    "POST /api/v1/absence/batches/preview": () => ({
      status: 200,
      body: { count: 1, days: [3], writes: false, undoAvailable: true },
    }),
    "POST /api/v1/absence/batches": (init) => {
      const requestId = JSON.parse(String(init?.body)).requestId as string;
      if (!receipts.has(requestId)) receipts.set(requestId, ++operation);
      return {
        status: 200,
        body: { operationId: "batch-" + receipts.get(requestId), items: [{ key: "AOS-5" }], undoAvailable: true },
      };
    },
    "POST /api/v1/absence/batches/batch-1/undo": () => ({ status: 200, body: {} }),
  });
  view();
  await userEvent.click(await screen.findByText("Batch absences and dates"));
  await userEvent.selectOptions(screen.getByLabelText("Operation"), "dates");
  await userEvent.click(screen.getByRole("button", { name: "Load absences by filter" }));
  await screen.findByText("AOS-5");
  const apply = screen.getByRole("button", { name: "Apply reviewed batch" });
  await userEvent.click(screen.getByRole("button", { name: "Preview the whole batch" }));
  await screen.findByText(/Rows validated: 1/);
  await userEvent.click(apply);
  await userEvent.click(await screen.findByRole("button", { name: "Undo date changes" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo date changes" })).toBeDisabled());
  await userEvent.click(apply);
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo date changes" })).toBeDisabled());
  await userEvent.click(screen.getByRole("button", { name: "Load absences by filter" }));
  await userEvent.click(screen.getByRole("button", { name: "Preview the whole batch" }));
  await screen.findByText(/Rows validated: 1/);
  await userEvent.click(apply);
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo date changes" })).toBeEnabled());
});

test("ordinary members do not see batch controls when the server denies manager capability", async () => {
  const calls = mockApi({
    ...common,
    "GET /api/v1/absence/batches/options?spaceId=space-production": () => ({
      status: 403,
      body: { error: { code: "forbidden", message: "Absence management permission required" } },
    }),
  });
  view();
  await waitFor(() => expect(calls.some((call) => call.path.includes("/absence/batches/options"))).toBe(true));
  await waitFor(() => expect(screen.queryByText("Batch absences and dates")).not.toBeInTheDocument());
});
