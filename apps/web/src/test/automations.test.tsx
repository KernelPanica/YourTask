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
  await user.selectOptions(screen.getByLabelText("Тип тикета"), "task");
  await screen.findByRole("option", { name: "Готово" });
  await user.selectOptions(screen.getByLabelText("Текущий статус"), "done");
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
