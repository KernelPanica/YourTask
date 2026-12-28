import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import type { StatusScheme, Ticket, TicketType } from "@yourtask/contracts";
import { TicketWorkflowView } from "../features/tickets/TicketWorkflowView";
import { I18nProvider } from "../i18n";
import { meFixture, mockApi } from "./utils";

const scheme: StatusScheme = {
  typeId: "story",
  spaceId: "space-production",
  inherited: false,
  strictOrder: true,
  statuses: ["Backlog", "Build", "Review", "Done"].map((name) => ({
    id: name,
    name,
    category: "in_progress",
    waiting: false,
    outcomes: [],
    requirements: [],
    responsibleRoles: [],
    freezeRequirements: false,
  })),
};
function mount(canMove = true, admin = false) {
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", admin ? "superadmin" : "member") }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [{ key: "due_date", name: "Срок" }] } }),
    "GET /api/v1/tickets/AOS-1/transition-readiness": () => ({
      status: 200,
      body: {
        version: 3,
        statusId: "Build",
        choices: [
          { statusId: "Backlog", blockers: [] },
          { statusId: "Review", blockers: ["hidden"] },
        ],
      },
    }),
  });
  const ticket = {
    key: "AOS-1",
    version: 3,
    statusId: "Build",
    spaceId: "space-production",
    permissions: { status: canMove },
    archived: null,
    masked: [],
    people: {},
  } as unknown as Ticket;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <MemoryRouter>
          <TicketWorkflowView
            ticket={ticket}
            scheme={scheme}
            type={{ id: "story", outcomes: [] } as unknown as TicketType}
          />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return calls;
}

test("active workflow lists directed forward and backward edges, current status and private blockers on demand", async () => {
  const calls = mount();
  expect(calls.some((call) => call.path.endsWith("/transition-readiness"))).toBe(false);
  fireEvent.click(screen.getByText("Посмотреть workflow"));
  await screen.findByText("Обязательное поле скрыто. Попросите коллегу с доступом заполнить его.");
  const current = document.querySelector('[aria-current="step"]') as HTMLElement;
  expect(current).toHaveTextContent("Build — Текущий статус");
  const outgoing = within(current).getByRole("list", { name: "Возможные переходы по схеме:" });
  expect(within(outgoing).getByText("Backlog")).toBeVisible();
  expect(within(outgoing).getByText("Review")).toBeVisible();
  expect(within(outgoing).queryByText("Done")).toBeNull();
  const incoming = within(current).getByRole("list", { name: "Входящие переходы по схеме:" });
  expect(within(incoming).getByText("Done")).toBeVisible();
  expect(screen.getByText("По схеме можно перейти на один шаг вперёд или вернуться назад.")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByText("Посмотреть workflow"));
  await waitFor(() => expect(document.querySelector(".ticket-workflow-view__body")).toBeNull());
});

test("readers can inspect every status with role explanation but never request status-only readiness", async () => {
  const calls = mount(false);
  fireEvent.click(screen.getByText("Посмотреть workflow"));
  await waitFor(() => expect(document.querySelector(".ticket-workflow-view__body > ol")?.children).toHaveLength(4));
  expect(screen.getAllByText(/прав.*менять статус|изменять статус|смену статуса/).length).toBeGreaterThan(0);
  expect(calls.some((call) => call.path.endsWith("/transition-readiness"))).toBe(false);
  expect(screen.queryByRole("link")).toBeNull();
});

test("workflow settings link preserves the ticket space and is permission gated", async () => {
  mount(true, true);
  fireEvent.click(screen.getByText("Посмотреть workflow"));
  const link = await screen.findByRole("link", { name: "Настроить схему этого типа в пространстве" });
  expect(link).toHaveAttribute("href", "/types/story/scheme?space=space-production");
});
