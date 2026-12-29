import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { emptyWorkflowTypeBindings, type WorkflowBindingsView } from "@yourtask/contracts";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test } from "vitest";
import { WorkflowBindingsPage } from "../features/setup/WorkflowBindingsPage";
import { I18nProvider } from "../i18n";
import { meFixture, mockApi, problem } from "./utils";

const endpoint = "/api/v1/ticket-types/custom/workflow-bindings?spaceId=west";
function openRules(conflict = false) {
  const initial: WorkflowBindingsView = {
    type: emptyWorkflowTypeBindings(),
    typeRevision: 4,
    schemeRevision: 8,
    schemeId: "local-scheme",
    inherited: false,
    canEdit: true,
    problems: [],
    statuses: { review: null, queue: "queued", rework: null },
    options: { types: [{ id: "custom", name: "Поставка" }], fields: [], links: [] },
  };
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", "superadmin") }),
    "GET /api/v1/ticket-types/custom/scheme?spaceId=west": () => ({
      status: 200,
      body: {
        statuses: [
          { id: "queued", name: "План" },
          { id: "ready", name: "Разбор" },
        ],
      },
    }),
    ["GET " + endpoint]: () => ({ status: 200, body: initial }),
    ["PUT " + endpoint]: () =>
      conflict ? problem(409, "conflict") : { status: 200, body: { typeRevision: 5, schemeRevision: 9 } },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="ru">
        <MemoryRouter initialEntries={["/types/custom/workflow-bindings?space=west"]}>
          <Routes>
            <Route path="/types/:id/workflow-bindings" element={<WorkflowBindingsPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { calls, user: userEvent.setup() };
}

test("saves status IDs and optional owner rules for a custom type, without resending the catalogue", async () => {
  const { calls, user } = openRules();
  const queue = await screen.findByLabelText("Очередь");
  expect(screen.getByRole("heading", { name: "Правила типа «Поставка»" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.selectOptions(queue, "Разбор");
  await user.click(screen.getByText("Владелец фичи"));
  await user.click(screen.getByLabelText("Назначать владельца для этого типа"));
  const fallback = screen.getByLabelText("Если владелец не назначен");
  expect(fallback).toHaveValue("none");
  await user.selectOptions(fallback, "team_lead,customer");
  await user.selectOptions(screen.getByLabelText("Откуда брать руководителя"), "feature_team");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText("Сохранено")).toBeVisible();
  const [save] = calls.filter((c) => c.method === "PUT");
  expect(save?.path).toBe(endpoint);
  const data = JSON.parse(String(save?.init?.body));
  expect(data).toEqual({
    type: {
      ...emptyWorkflowTypeBindings(),
      feature: true,
      owner: {
        sources: ["team_lead", "customer"],
        teamKind: "feature_team",
        ambiguity: "empty",
      },
    },
    typeRevision: 4,
    schemeRevision: 8,
    schemeId: "local-scheme",
    statuses: { review: null, queue: "ready", rework: null },
  });
  expect(queue).toHaveValue("ready");
});

test("a stale edit keeps the multiline headings draft until discard", async () => {
  const { user, calls } = openRules(true);
  await user.click(await screen.findByText("Разделы отчёта о баге"));
  await user.click(screen.getByRole("button", { name: "Добавить раздел" }));
  const headings = screen.getByLabelText("Заголовки в описании");
  await user.type(headings, " Шаги{Enter}Steps{Enter}");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText(/Правила уже изменились/)).toBeVisible();
  expect(headings).toHaveValue(" Шаги\nSteps\n");
  const action = calls.find((c) => c.method === "PUT");
  expect(JSON.parse(String(action?.init?.body)).type.reportSections[0].headings).toEqual(["Шаги", "Steps"]);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(screen.queryByLabelText("Заголовки в описании")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
});
