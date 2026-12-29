import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { Ticket, TicketType } from "@yourtask/contracts";
import { PropertiesCard } from "../features/tickets/TicketProperties";
import { ReworkPanel } from "../features/tickets/ReworkPanel";
import { I18nProvider } from "../i18n";
import { mockApi, ticketExtras } from "./utils";

const person = { id: "owner", name: "Владелец", email: null, deactivated: false };
const ticket = {
  ...ticketExtras,
  id: "t1",
  key: "AOS-1",
  version: 3,
  typeId: "story",
  spaceId: "space",
  people: { assignees: [], owner: null, watchers: [], customer: null, tester: null },
  canSetOwner: true,
  values: {},
  priority: "normal",
  tags: [],
  startDate: null,
  endDate: null,
  blocked: false,
} as unknown as Ticket;
const type = { id: "story", fieldIds: [] } as unknown as TicketType;
function mount(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="ru">{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}
function api() {
  return mockApi({
    "GET /api/v1/people": () => ({ status: 200, body: { items: [person] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
  });
}

test("owner in standard properties saves with priority in a single card PATCH", async () => {
  let submitted: unknown;
  mockApi({
    "GET /api/v1/people": () => ({ status: 200, body: { items: [person] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "PATCH /api/v1/tickets/AOS-1": (init) => {
      submitted = JSON.parse(String(init?.body));
      return { status: 200, body: ticket };
    },
  });
  mount(<PropertiesCard ticket={ticket} type={type} onError={() => () => {}} statusControl={null} />);
  await userEvent.click(screen.getByText("Владелец фичи").closest("summary")!);
  const select = await screen.findByLabelText("Владелец фичи");
  await screen.findByRole("option", { name: person.name });
  fireEvent.change(select, { target: { value: person.id } });
  await userEvent.click(screen.getByText("Приоритет").closest("summary")!);
  fireEvent.change(await screen.findByLabelText("Приоритет"), { target: { value: "high" } });
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(submitted).toEqual({ version: 3, people: { ownerId: person.id }, priority: "high" }));
  expect(screen.queryByRole("button", { name: "Назначить владельца" })).toBeNull();
});

test("single assignee changes preview the new owner and only send the ordinary assignment", async () => {
  const next = { ...person, id: "next", name: "Новый исполнитель" };
  let submitted: unknown;
  const original = { ...ticket, canSetOwner: false, people: { ...ticket.people, assignees: [person], owner: person } };
  mockApi({
    "GET /api/v1/people": () => ({ status: 200, body: { items: [person, next] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "PATCH /api/v1/tickets/AOS-1": (init) => {
      submitted = JSON.parse(String(init?.body));
      return { status: 200, body: { ...original, people: { ...original.people, assignees: [next], owner: next } } };
    },
  });
  const { container } = mount(
    <PropertiesCard ticket={original} type={type} onError={() => () => {}} statusControl={null} />,
  );
  const ownerRow = screen.getByText("Владелец фичи").closest(".ticket-property")!;
  expect(ownerRow).toHaveTextContent(person.name);
  expect(ownerRow.querySelector("summary")).toBeNull();
  await userEvent.click(container.querySelector('[data-transition-editor="assignees"] summary')!);
  await userEvent.click(await screen.findByRole("checkbox", { name: person.name }));
  await userEvent.click(await screen.findByRole("checkbox", { name: next.name }));
  expect(ownerRow).toHaveTextContent(next.name);
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(submitted).toEqual({ version: 3, people: { assigneeIds: [next.id] } }));
});

test("readers see the existing owner without an owner editor", () => {
  api();
  mount(
    <PropertiesCard
      ticket={{ ...ticket, canSetOwner: false, people: { ...ticket.people, owner: person } }}
      type={type}
      onError={() => () => {}}
      statusControl={null}
    />,
  );
  expect(screen.getByText(person.name)).toBeInTheDocument();
  expect(screen.queryByLabelText("Владелец фичи")).toBeNull();
});

test("empty rework stays compact and offers no second owner form", async () => {
  mockApi({
    "GET /api/v1/tickets/AOS-1/rework": () => ({
      status: 200,
      body: {
        feature: { id: "t1", key: "AOS-1", version: 3 },
        owner: person,
        canSetOwner: true,
        canReport: true,
        bugs: [],
        counts: { undecided: 0, rework: 0, known: 0 },
      },
    }),
  });
  const { container } = mount(<ReworkPanel ticket={ticket} />);
  await screen.findByRole("button", { name: "Нашёл проблему" });
  expect(container.querySelector(".rework-panel--empty")).not.toBeNull();
  expect(container.querySelector("form")).toBeNull();
  expect(screen.queryByText("Владелец фичи")).toBeNull();
});
