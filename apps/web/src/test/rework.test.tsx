import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import type { ReworkBug, Ticket } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { ReworkBugRow, ReworkPanel } from "../features/tickets/ReworkPanel";
import { mockApi, ticketExtras } from "./utils";

const coder = { id: "coder", name: "Кодер", email: null, deactivated: false };
const ticket = {
  ...ticketExtras,
  number: 23,
  spaceId: "space-production",
  typeId: "type-bug",
  statusId: "status-bug-test",
  description: "Проблема камеры",
  checklist: [],
  values: {},
  priority: "normal",
  tags: [],
  startDate: null,
  endDate: null,
  blocked: false,
  blockedReason: null,
  cancelReason: null,
  archived: null,
  legacyNumber: null,
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-11-29T00:00:00.000Z",
  updatedAt: "2026-11-29T00:00:00.000Z",
  permissions: { ...ticketExtras.permissions, frozen: false },
  id: "bug",
  key: "AOS-23",
  version: 4,
  title: "Камера дёргается",
  outcome: null,
  people: { assignees: [coder], tester: null, customer: null, watchers: [] },
} as Ticket;
const bug: ReworkBug = {
  ticket,
  feature: { id: "story", key: "AOS-20", title: "Камера героя" },
  featureAssignees: [coder],
  statusName: "Test",
  decision: null,
  foundIn: "test",
  reworkRounds: 0,
  fixState: "waiting_fix",
  suggestedDecision: "before_acceptance",
  canDecide: true,
  canFix: false,
  canReject: false,
  canClose: false,
};
function renderRework(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

test("the owner accepts the default assignees in one click", async () => {
  let request: unknown;
  mockApi({
    "POST /api/v1/tickets/AOS-23/rework/decision": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 200, body: ticket };
    },
  });
  renderRework(<ReworkBugRow bug={bug} />);
  fireEvent.click(screen.getByRole("button", { name: /До приёмки/ }));
  await waitFor(() => expect(request).toEqual({ version: 4, decision: "before_acceptance" }));
});

test("failed verification requires a comment and posts a rework action", async () => {
  let request: unknown;
  mockApi({
    "POST /api/v1/tickets/AOS-23/rework/reject": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 200, body: ticket };
    },
  });
  renderRework(
    <ReworkBugRow
      bug={{ ...bug, decision: "before_acceptance", canDecide: false, canReject: true, fixState: "waiting_review" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Не прошло" }));
  const submit = screen.getAllByRole("button", { name: "Не прошло" }).at(-1)!;
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Что не прошло проверку"), { target: { value: "Рывок остался при прыжке" } });
  fireEvent.click(submit);
  await waitFor(() => expect(request).toEqual({ version: 4, comment: "Рывок остался при прыжке" }));
});

test("reporting a problem needs only summary and evidence", async () => {
  let request: unknown;
  const view = {
    feature: { id: "story", key: "AOS-20", title: "Камера героя", version: 7 },
    owner: coder,
    bugs: [],
    counts: { undecided: 0, rework: 0, known: 0 },
    canReport: true,
    canSetOwner: false,
  };
  mockApi({
    "GET /api/v1/tickets/AOS-20/rework": () => ({ status: 200, body: view }),
    "POST /api/v1/tickets/AOS-20/test-bugs": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 200, body: { ticket } };
    },
  });
  renderRework(<ReworkPanel ticket={{ ...ticket, key: "AOS-20" }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Нашёл проблему" }));
  const form = screen.getByRole("form", { name: "Нашёл проблему" });
  fireEvent.change(within(form).getByLabelText("Кратко о проблеме"), { target: { value: "Камера дёргается" } });
  fireEvent.change(within(form).getByLabelText("Что произошло"), { target: { value: "Повторяется при прыжке" } });
  fireEvent.click(within(form).getByRole("button", { name: "Создать баг" }));
  await waitFor(() =>
    expect(request).toEqual({ version: 7, title: "Камера дёргается", evidence: "Повторяется при прыжке" }),
  );
});

test("custom feature reports send only server-provided severity option IDs", async () => {
  let request: unknown;
  const view = {
    feature: { id: "custom", key: "CUSTOM-20", title: "Custom workflow", version: 7 },
    owner: coder,
    bugs: [],
    counts: { undecided: 0, rework: 0, known: 0 },
    canReport: true,
    canSetOwner: false,
    severityOptions: [{ id: "severity-urgent-custom", label: "Urgent custom" }],
  };
  mockApi({
    "GET /api/v1/tickets/CUSTOM-20/rework": () => ({ status: 200, body: view }),
    "POST /api/v1/tickets/CUSTOM-20/test-bugs": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 200, body: { ticket } };
    },
  });
  renderRework(
    <ReworkPanel ticket={{ ...ticket, key: "CUSTOM-20", typeId: "custom-feature", reworkAvailable: true }} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Нашёл проблему" }));
  const form = screen.getByRole("form", { name: "Нашёл проблему" });
  fireEvent.change(within(form).getByLabelText("Кратко о проблеме"), { target: { value: "Custom report" } });
  fireEvent.change(within(form).getByLabelText("Что произошло"), { target: { value: "Observed issue" } });
  fireEvent.change(within(form).getByLabelText("Критичность"), { target: { value: "severity-urgent-custom" } });
  fireEvent.click(within(form).getByRole("button", { name: "Создать баг" }));
  await waitFor(() =>
    expect(request).toEqual({
      version: 7,
      title: "Custom report",
      evidence: "Observed issue",
      severity: "severity-urgent-custom",
    }),
  );
});
