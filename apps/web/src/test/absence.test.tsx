import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import type { Space, Ticket, TicketType } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { AbsenceDetails } from "../features/tickets/AbsenceFields";
import { TicketsPanel } from "../features/tickets/TicketsPanel";
import { meFixture, mockApi, ticketExtras } from "./utils";

const person = { id: "u1", name: "Анна Тестова", email: null, deactivated: false };
const absenceType = {
  id: "type-absence",
  key: "Absence",
  name: "Отсутствие",
  templates: [],
} as unknown as TicketType;
const space = { id: "space-core", slug: "core", rights: ["view", "create"] } as Space;
const ticket = {
  ...ticketExtras,
  id: "absence",
  key: "AOS-25",
  typeId: absenceType.id,
  spaceId: space.id,
  version: 1,
  title: "Отсутствие: Анна Тестова, 18.11–22.11",
  startDate: "2026-11-18",
  endDate: "2026-11-22",
  people: { assignees: [person], watchers: [], customer: null, tester: null },
  values: { absence_reason: "Личная причина" },
  archived: null,
} as unknown as Ticket;
function renderAbsence(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

test("absence is created for self with the whole period and private reason in one request", async () => {
  let request: unknown;
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture() }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [absenceType] } }),
    "GET /api/v1/absence/people": () => ({ status: 200, body: { items: [person] } }),
    "POST /api/v1/tickets": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 201, body: ticket };
    },
  });
  renderAbsence(<TicketsPanel space={space} />);
  fireEvent.click(screen.getByRole("button", { name: "Создать тикет" }));
  const dialog = within(await screen.findByRole("dialog"));
  await waitFor(() => expect(dialog.getByLabelText("Кто отсутствует")).toHaveTextContent(person.name));
  expect(dialog.queryByLabelText("Название")).not.toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Первый день отсутствия"), { target: { value: "2026-11-18" } });
  fireEvent.change(dialog.getByLabelText("Последний день отсутствия"), { target: { value: "2026-11-22" } });
  fireEvent.change(dialog.getByLabelText("Причина отсутствия"), { target: { value: "Личная причина" } });
  fireEvent.click(dialog.getByRole("button", { name: "Создать тикет" }));
  await waitFor(() =>
    expect(request).toEqual({
      spaceId: space.id,
      typeId: absenceType.id,
      title: "Отсутствие",
      startDate: "2026-11-18",
      endDate: "2026-11-22",
      people: { assigneeIds: ["u1"] },
      values: { absence_reason: "Личная причина" },
    }),
  );
});

test("masked absence does not render a reason even if the field is accidentally present", () => {
  renderAbsence(
    <AbsenceDetails
      ticket={{
        ...ticket,
        masked: ["absence_reason"],
        permissions: { ...ticket.permissions, edit: false, dates: false },
      }}
      onError={() => () => {}}
    />,
  );
  expect(screen.getByText("Анна Тестова")).toBeVisible();
  expect(screen.queryByText("Личная причина")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Изменить" })).not.toBeInTheDocument();
});

test("editing an absence saves dates and reason together", async () => {
  let request: unknown;
  mockApi({
    "PATCH /api/v1/tickets/AOS-25": (init) => {
      request = JSON.parse(String(init?.body));
      return { status: 200, body: { ...ticket, version: 2 } };
    },
  });
  renderAbsence(<AbsenceDetails ticket={ticket} onError={() => () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  await waitFor(() => expect(screen.getByLabelText("Последний день отсутствия")).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Последний день отсутствия"), { target: { value: "2026-11-23" } });
  fireEvent.change(screen.getByLabelText("Причина отсутствия"), { target: { value: "Продление" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() =>
    expect(request).toEqual({
      version: 1,
      startDate: "2026-11-18",
      endDate: "2026-11-23",
      values: { absence_reason: "Продление" },
    }),
  );
});
