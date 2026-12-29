import { screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { mockApi, renderApp, meFixture } from "./utils";
import { planningDraft, planningPayload, type PlanningSettings } from "../features/setup/PlanningSettingsPage";
const initial: PlanningSettings = {
  revision: 1,
  spaces: [{ id: "space", name: "Team space" }],
  people: [{ id: "person", name: "Alice" }],
  teams: [{ id: "team", name: "Delivery" }],
  slices: [{ spaceId: "space", label: "Team" }],
  schedules: [
    {
      kind: "team",
      id: "team",
      from: "2026-01-01",
      calendar: { week: [[], [[540, 1020]], [], [], [], [], []], exceptions: {} },
    },
  ],
};
const shell = (locale: "ru" | "en" = "ru", role: "member" | "superadmin" = "superadmin") => ({
  "GET /api/v1/me": () => ({ status: 200, body: meFixture(locale, role) }),
  "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
  "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
});
test("planning editor saves named slices and HH:MM intervals with dated non-working exceptions", async () => {
  let saved: unknown;
  mockApi({
    ...shell(),
    "GET /api/v1/admin/planning": () => ({ status: 200, body: initial }),
    "PUT /api/v1/admin/planning": (init) => {
      saved = JSON.parse(String(init?.body));
      return { status: 200, body: { revision: 2 } };
    },
  });
  renderApp("/settings/planning");
  await screen.findByDisplayValue("Team");
  const label = screen.getByRole("textbox", { name: "Название среза" });
  await userEvent.clear(label);
  await userEvent.type(label, "Delivery group");
  expect(screen.getByText("Есть несохранённые изменения")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Добавить исключение" }));
  fireEvent.change(screen.getByLabelText("Дата исключения"), { target: { value: "2026-02-01" } });
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Сохранено");
  expect(saved).toMatchObject({
    revision: 1,
    slices: [{ spaceId: "space", label: "Delivery group" }],
    schedules: [
      {
        id: "team",
        kind: "team",
        from: "2026-01-01",
        calendar: { week: [[], [[540, 1020]], [], [], [], [], []], exceptions: { "2026-02-01": [] } },
      },
    ],
  });
  expect(screen.getByText(/личный график сотрудника/)).toBeInTheDocument();
});
test("invalid intervals block writes; conflicts retain draft and provide explicit reload", async () => {
  let calls = 0;
  mockApi({
    ...shell(),
    "GET /api/v1/admin/planning": () => ({ status: 200, body: initial }),
    "PUT /api/v1/admin/planning": () => {
      calls++;
      return { status: 409, body: { code: "conflict", title: "Conflict" } };
    },
  });
  renderApp("/settings/planning");
  await screen.findByDisplayValue("09:00");
  fireEvent.change(screen.getByRole("textbox", { name: "Понедельник · Конец 1" }), { target: { value: "08:00" } });
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(calls).toBe(0);
  expect(await screen.findByRole("alert")).toHaveTextContent("без пересечений");
  fireEvent.change(screen.getByRole("textbox", { name: "Понедельник · Конец 1" }), { target: { value: "18:00" } });
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Ваши правки сохранены");
  expect(screen.getByDisplayValue("18:00")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Загрузить сохранённое — сбросить правки" }));
  await screen.findByDisplayValue("17:00");
});
test("only Task administrators request planning settings; English editor labels are readable", async () => {
  const calls = mockApi({
    ...shell("en", "member"),
    "GET /api/v1/admin/planning": () => ({ status: 200, body: initial }),
  });
  renderApp("/settings/planning");
  await screen.findByText("Task administrators can manage these settings.");
  expect(calls.some((call) => call.path.includes("/api/v1/admin/planning"))).toBe(false);
});
test("calendar validation preserves Sunday index, accepts midnight endpoints, rejects duplicate rules and invalid dates", () => {
  const draft = planningDraft(initial),
    text = (ru: string) => ru;
  draft.schedules[0]!.week[0] = [["00:00", "24:00"]];
  expect(planningPayload(draft, initial, text).schedules[0]!.calendar.week[0]).toEqual([[0, 1440]]);
  draft.schedules[0]!.exceptions = [{ key: 20, date: "2025-12-31", slots: [] }];
  expect(() => planningPayload(draft, initial, text)).toThrow("не раньше");
  draft.schedules[0]!.exceptions = [];
  draft.schedules.push({ ...draft.schedules[0]!, key: 21 });
  expect(() => planningPayload(draft, initial, text)).toThrow("повторяется");
});

test("an explicitly delegated Task administrator sees the English planning page and setup link", async () => {
  const member = { ...meFixture("en", "member"), canAdminister: true };
  mockApi({
    ...shell("en"),
    "GET /api/v1/me": () => ({ status: 200, body: member }),
    "GET /api/v1/admin/planning": () => ({ status: 200, body: initial }),
  });
  renderApp("/settings/planning");
  await screen.findByText("Week: 0 is Sunday");
  expect(screen.getByRole("link", { name: "Planning" })).toHaveAttribute("href", "/settings/planning");
  expect(screen.getByRole("textbox", { name: "Monday · Start 1" })).toHaveValue("09:00");
  expect(screen.getByText("0 · Sunday")).toBeInTheDocument();
  expect(screen.getByText("6 · Saturday")).toBeInTheDocument();
});
