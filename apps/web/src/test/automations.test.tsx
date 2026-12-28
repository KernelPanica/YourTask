import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { SpaceAutomations } from "../features/spaces/SpaceAutomations";
import { mockApi } from "./utils";

test("visual rule editor saves event, conditions and assignment without a code editor", async () => {
  let saved: unknown;
  mockApi({
    "GET /api/v1/spaces/space/scheduled-automations": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/search/vocabulary": () => ({ status: 200, body: { fields: [] } }),
    "GET /api/v1/spaces/space/automations": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [{ id: "task", name: "Задача" }] } }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [{ id: "anna", name: "Анна" }] } }),
    "GET /api/v1/ticket-types/task/scheme?spaceId=space": () => ({
      status: 200,
      body: { statuses: [{ id: "done", name: "Готово" }] },
    }),
    "POST /api/v1/spaces/space/automations": (init) => {
      saved = JSON.parse(String(init?.body));
      return { status: 201, body: { id: "rule", ...(saved as object) } };
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="ru">
        <SpaceAutomations spaceId="space" />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Добавить правило" }));
  await user.type(screen.getByLabelText("Название правила"), "Назначить после завершения");
  await user.selectOptions(screen.getByLabelText("Когда"), "status_changed");
  await user.click(screen.getByRole("button", { name: /^Если/ }));
  await user.selectOptions(screen.getByLabelText("Тип тикета"), "task");
  await screen.findByRole("option", { name: "Готово" });
  await user.selectOptions(screen.getByLabelText("Текущий статус"), "done");
  await user.click(screen.getByRole("button", { name: /Добавить комментарий/ }));
  await user.selectOptions(screen.getByLabelText("Тогда"), "assign");
  await user.selectOptions(screen.getByLabelText("Исполнитель"), "anna");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() =>
    expect(saved).toEqual({
      name: "Назначить после завершения",
      enabled: true,
      event: "status_changed",
      conditions: { typeId: "task", statusId: "done" },
      action: { kind: "assign", assigneeId: "anna" },
    }),
  );
});

test("template steps can be reordered, removed and saved without losing the conditions", async () => {
  let saved: unknown;
  mockApi({
    "GET /api/v1/spaces/space/scheduled-automations": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/search/vocabulary": () => ({ status: 200, body: { fields: [] } }),
    "GET /api/v1/spaces/space/automations": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [] } }),
    "POST /api/v1/spaces/space/automations": (init) => {
      saved = JSON.parse(String(init?.body));
      return { status: 201, body: { id: "r" } };
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="ru">
        <SpaceAutomations spaceId="space" />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const click = async (name: string | RegExp) => user.click(await screen.findByRole("button", { name }));
  await click("Добавить правило");
  await click("Срочные ошибки");
  await user.selectOptions(screen.getByLabelText("Совпадение условий"), "any");
  await user.selectOptions(screen.getByLabelText("Назначение"), "true");
  await click(/2 · Добавить метку/);
  await click("Переместить выше");
  await click("Добавить действие");
  await click("Сохранить");
  expect(saved).toBeUndefined();
  expect(screen.getByRole("alert")).toHaveTextContent("Заполните действие 3");
  await click("Удалить действие");
  await click("Сохранить");
  await waitFor(() =>
    expect(saved).toMatchObject({
      conditions: { match: "any", tag: "bug", unassigned: true },
      action: { kind: "add_tag", tag: "urgent" },
      additionalActions: [{ kind: "priority", priority: "high" }],
    }),
  );
});
