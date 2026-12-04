import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import type { SharedWorkView, Ticket, TicketType } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { SharedWorkPanel } from "../features/tickets/SharedWorkPanel";
import { mockApi, ticketExtras } from "./utils";

const coordinator = { id: "coordinator", name: "Координатор", email: null, deactivated: false };
const ticket = {
  ...ticketExtras,
  number: 500,
  spaceId: "space-production",
  typeId: "type-build",
  statusId: "status-build-backlog",
  description: "Сборка плейтеста",
  checklist: [],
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
  people: { assignees: [], tester: null, customer: null, watchers: [] },
  id: "shared",
  key: "AOS-500",
  version: 3,
  title: "Билд плейтеста",
  values: {},
  outcome: null,
} as Ticket;
const build = { id: "type-build", key: "build" } as TicketType;
const teams = [
  { id: "frogs", name: "Жабы" },
  { id: "pigs", name: "Хрюшки" },
  { id: "lizards", name: "Ящеры" },
];
const view: SharedWorkView = {
  ticket,
  coordinator,
  manualTeamIds: ["pigs"],
  involvedTeams: teams.slice(0, 2),
  parts: [
    {
      ticket: { ...ticket, id: "part", key: "AOS-501", title: "Часть Жаб", outcome: "done" },
      team: teams[0]!,
      statusName: "Done",
    },
  ],
  canConfigure: true,
  canCreateParts: true,
};
function mount(value: SharedWorkView, extra: Parameters<typeof mockApi>[0] = {}) {
  mockApi({
    "GET /api/v1/tickets/AOS-500/shared": () => ({ status: 200, body: value }),
    "GET /api/v1/feature-teams": () => ({ status: 200, body: { items: teams } }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [coordinator] } }),
    "GET /api/v1/ticket-types": () => ({
      status: 200,
      body: { items: [{ id: "type-task", key: "task", name: "Задача" }] },
    }),
    ...extra,
  });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <MemoryRouter>
          <SharedWorkPanel ticket={ticket} type={build} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

test("shared parts create only selected teams that do not already have a visible part", async () => {
  let created: unknown;
  mount(view, {
    "POST /api/v1/tickets/AOS-500/shared/parts": (init) => {
      created = JSON.parse(String(init?.body));
      return { status: 200, body: view };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Создать части для команд" }));
  const form = screen.getByRole("form", { name: "Создать части для команд" });
  expect(within(form).queryByRole("checkbox", { name: "Жабы" })).toBeNull();
  await waitFor(() => expect(within(form).getByRole("checkbox", { name: "Хрюшки" })).toBeChecked());
  fireEvent.click(within(form).getByRole("checkbox", { name: "Ящеры" }));
  fireEvent.click(within(form).getByRole("button", { name: "Создать части (2)" }));
  await waitFor(() => expect(created).toEqual({ version: 3, teamIds: ["pigs", "lizards"], typeId: "type-task" }));
});

test("derived teams stay visible while only manual teams appear selected in configuration", async () => {
  mount(view);
  expect(await screen.findByText("Готово 1 из 1")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Команды и координатор" }));
  const form = screen.getByRole("form", { name: "Команды и координатор" });
  expect(within(form).getByRole("checkbox", { name: "Жабы" })).not.toBeChecked();
  expect(within(form).getByRole("checkbox", { name: "Хрюшки" })).toBeChecked();
});
