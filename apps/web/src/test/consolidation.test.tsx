import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { ConsolidationActions } from "../features/consolidation/ConsolidationActions";
import { mockApi } from "./utils";
const allowed = {
  transfer: true,
  merge: true,
  clone: true,
  edit: true,
  parents: true,
  archive: true,
  unarchive: true,
  trash: true,
  restore: true,
};
const caps = {
  count: 2,
  items: [
    { key: "AOS-1", title: "One" },
    { key: "AOS-2", title: "Two" },
  ],
  allowed,
};
const common = {
  "GET /api/v1/spaces": () => ({
    status: 200,
    body: { items: [{ id: "target", name: "Target", rights: ["create"] }] },
  }),
  "POST /api/v1/consolidation/capabilities": () => ({ status: 200, body: caps }),
};
function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <ConsolidationActions keys={["AOS-1", "AOS-2"]} query='space = "one"' />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const plan = {
  id: "plan",
  count: 2,
  affected: 2,
  action: "transfer",
  items: [{ key: "AOS-1", title: "One", version: 1, spaceId: "source", statusId: "todo" }],
  changes: [{ key: "AOS-1", fields: [{ field: "space_id", before: "source", after: "target" }] }],
};
test("transfer previews exact selection and only confirms on a separate action; undo uses the same package", async () => {
  const calls = mockApi({
    ...common,
    "POST /api/v1/consolidation/preview": () => ({ status: 200, body: plan }),
    "POST /api/v1/consolidation/plan/confirm": () => ({
      status: 200,
      body: { id: "plan", keys: ["AOS-1", "AOS-2"], undoAvailable: true },
    }),
    "POST /api/v1/consolidation/plan/undo": () => ({ status: 200, body: { id: "plan", undone: true } }),
  });
  view();
  await userEvent.click(screen.getByText("Reviewed package: transfer, duplicates and recovery"));
  await screen.findByText(/Included in the reviewed package: 2/);
  await userEvent.selectOptions(screen.getByLabelText("Destination space"), "target");
  await userEvent.type(screen.getByLabelText("Transfer reason"), "Synthetic review");
  await userEvent.click(screen.getByRole("button", { name: "Preview package" }));
  await screen.findByText(/Tickets reviewed: 2/);
  expect(calls.some((call) => call.path.endsWith("/confirm"))).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Confirm this exact package" }));
  await screen.findByText(/Package applied: 2/);
  await userEvent.click(screen.getByRole("button", { name: "Safely undo package" }));
  expect(calls.filter((call) => call.path.endsWith("/confirm"))).toHaveLength(1);
  expect(calls.filter((call) => call.path.endsWith("/undo"))).toHaveLength(1);
  const body = JSON.parse(String(calls.find((call) => call.path.endsWith("/preview"))?.init?.body));
  expect(body).toMatchObject({
    selection: { keys: ["AOS-1", "AOS-2"], includeDescendants: false },
    action: { kind: "transfer", targetSpaceId: "target", reason: "Synthetic review" },
  });
});
test("cancellation never confirms and a changed draft cannot confirm its old preview", async () => {
  const calls = mockApi({
    ...common,
    "POST /api/v1/consolidation/preview": () => ({ status: 200, body: plan }),
    "POST /api/v1/consolidation/plan/cancel": () => ({ status: 200, body: { cancelled: true } }),
  });
  view();
  await userEvent.click(screen.getByText("Reviewed package: transfer, duplicates and recovery"));
  await screen.findByText(/Included in the reviewed package: 2/);
  await userEvent.selectOptions(screen.getByLabelText("Destination space"), "target");
  await userEvent.type(screen.getByLabelText("Transfer reason"), "Review");
  await userEvent.click(screen.getByRole("button", { name: "Preview package" }));
  await screen.findByRole("button", { name: "Confirm this exact package" });
  await userEvent.click(screen.getByRole("button", { name: "Cancel without changes" }));
  expect(calls.some((call) => call.path.endsWith("/confirm"))).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Preview package" }));
  await screen.findByRole("button", { name: "Confirm this exact package" });
  await userEvent.type(screen.getByLabelText("Transfer reason"), " changed");
  expect(screen.queryByRole("button", { name: "Confirm this exact package" })).not.toBeInTheDocument();
});
