import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { ScheduledAutomations } from "../features/spaces/ScheduledAutomations";
import { mockApi } from "./utils";
const base = "/api/v1/spaces/space-production/scheduled-automations";
function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <ScheduledAutomations spaceId="space-production" />
      </I18nProvider>
    </QueryClientProvider>,
  );
}
test("a disabled rule requires a reviewed version before explicit enable and never runs merely by opening settings", async () => {
  let rule = {
    id: "rule",
    version: 1,
    authorId: "synthetic-author",
    name: "Weekly task",
    enabled: false,
    query: "",
    schedule: { kind: "weekly", timezone: "UTC", weekday: 5, hour: 9, minute: 0 },
    action: { kind: "create", typeId: "type-task", templateId: "template-task", title: "Synthetic" },
  };
  const calls = mockApi({
    ["GET " + base]: () => ({ status: 200, body: { items: [rule] } }),
    ["POST " + base + "/rule/preview"]: () => ({
      status: 200,
      body: { ruleVersion: 1, items: [{ key: "create", result: "ready", detail: "" }] },
    }),
    ["PUT " + base + "/rule"]: (init) => {
      const body = JSON.parse(String(init?.body));
      rule = { ...rule, ...body, version: 2 };
      return { status: 200, body: rule };
    },
  });
  view();
  const enable = await screen.findByRole("button", { name: "Enable reviewed version" });
  expect(enable).toBeDisabled();
  expect(calls.some((c) => c.method !== "GET")).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByText(/Preview finished without saving/);
  expect(enable).toBeEnabled();
  await userEvent.click(enable);
  await screen.findByRole("button", { name: "Disable" });
  const save = calls.find((c) => c.method === "PUT");
  expect(JSON.parse(String(save?.init?.body))).toEqual({
    name: "Weekly task",
    enabled: true,
    query: "",
    schedule: rule.schedule,
    action: rule.action,
    version: 1,
  });
  expect(calls.some((c) => c.path.endsWith("/run"))).toBe(false);
});
test("the no-code editor creates a schedule disabled and offers dates and event triggers", async () => {
  const calls = mockApi({
    ["GET " + base]: () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types": () => ({
      status: 200,
      body: { items: [{ id: "type-task", key: "task", name: "Task" }] },
    }),
    "GET /api/v1/ticket-types/type-task/templates": () => ({
      status: 200,
      body: { items: [{ id: "template-task", name: "Standard task" }] },
    }),
    ["POST " + base]: () => ({ status: 201, body: { id: "new-rule", version: 1 } }),
  });
  view();
  await userEvent.click(await screen.findByRole("button", { name: "Add schedule" }));
  expect(screen.getByRole("option", { name: "Date field" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Event" })).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("Rule name"), "Synthetic rule");
  await userEvent.selectOptions(screen.getByLabelText("Ticket type"), "type-task");
  await screen.findByRole("option", { name: "Standard task" });
  await userEvent.selectOptions(screen.getByLabelText("Template"), "template-task");
  await userEvent.type(screen.getByLabelText("New ticket title"), "Synthetic task");
  await userEvent.click(screen.getByRole("button", { name: "Save disabled" }));
  const save = calls.find((c) => c.method === "POST");
  expect(JSON.parse(String(save?.init?.body))).toMatchObject({
    enabled: false,
    name: "Synthetic rule",
    action: { kind: "create", typeId: "type-task", templateId: "template-task", title: "Synthetic task" },
  });
});
