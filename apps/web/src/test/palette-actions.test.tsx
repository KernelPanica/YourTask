import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
import type { Ticket } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { PaletteActions, type PaletteAction } from "../features/search/PaletteActions";
import { meFixture, mockApi, ticketExtras } from "./utils";

const ticket = {
  ...ticketExtras,
  key: "AOS-1",
  title: "Existing",
  typeId: "task",
  spaceId: "core",
  statusId: "queue",
  version: 7,
  archived: null,
  people: { assignees: [], watchers: [], customer: null, tester: null },
  description: "",
  checklist: [],
  values: {},
} as unknown as Ticket;
const types = [
  { id: "absence", key: "absence", name: "Absence", outcomes: [] },
  { id: "task", key: "task", name: "Task", outcomes: [{ key: "done", label: "Completed" }] },
  { id: "epic", key: "epic", name: "Epic", outcomes: [] },
];
const status = (id: string, category: string, extra = {}) => ({
  id,
  name: id,
  category,
  outcomes: category === "done" ? ["done", "cancelled"] : [],
  requirements: [],
  responsibleRoles: [],
  ...extra,
});
function api(extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
    "GET /api/v1/spaces": () => ({
      status: 200,
      body: {
        items: [
          { id: "readonly", name: "Read only", slug: "readonly", rights: ["view"] },
          { id: "core", name: "Core", slug: "core", rights: ["create"] },
        ],
      },
    }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: types } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types/task/scheme?spaceId=core": () => ({
      status: 200,
      body: {
        strictOrder: false,
        statuses: [status("queue", "queue"), status("done", "done")],
      },
    }),
    ...extra,
  });
}
function mount(action: PaletteAction, current = ticket) {
  const onDone = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <PaletteActions action={action} ticket={current} spaceId="core" onDone={onDone} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return onDone;
}

describe("palette inline actions", () => {
  test.each(["create", "child", "parent"] as const)(
    "%s uses permitted defaults and atomic hierarchy creation",
    async (action) => {
      const calls = api({ "POST /api/v1/tickets": () => ({ status: 201, body: { ...ticket, key: "AOS-2" } }) });
      const onDone = mount(
        action,
        action === "child" ? { ...ticket, permissions: { ...ticket.permissions, move: false } } : ticket,
      );
      const title = await screen.findByRole("textbox");
      await waitFor(() => expect(title).toHaveFocus());
      expect(screen.queryByRole("option", { name: "Read only" })).not.toBeInTheDocument();
      if (action !== "create") expect(screen.queryByRole("option", { name: "Absence" })).not.toBeInTheDocument();
      await userEvent.type(title, "  New ticket  {Enter}");
      await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ key: "AOS-2" }), true));
      const request = calls.find((call) => call.method === "POST");
      expect(JSON.parse(String(request?.init?.body))).toEqual({
        spaceId: "core",
        typeId: action === "parent" ? "epic" : "task",
        title: "New ticket",
        ...(action === "child" ? { parentKey: "AOS-1" } : action === "parent" ? { childKey: "AOS-1" } : {}),
      });
    },
  );

  test("selected parent is sent by the real create form", async () => {
    const calls = api({
      "POST /api/v1/tickets/parent-suggestions": () => ({
        status: 200,
        body: { items: [{ key: "AOS-20", title: "Platform", reasons: ["textual_match"] }] },
      }),
      "POST /api/v1/tickets": () => ({ status: 201, body: { ...ticket, key: "AOS-2" } }),
    });
    const onDone = mount("create");
    await userEvent.type(await screen.findByRole("textbox"), "Platform task");
    await userEvent.click(await screen.findByRole("button", { name: /AOS-20/ }));
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const request = calls.find((call) => call.path === "/api/v1/tickets" && call.method === "POST");
    expect(JSON.parse(String(request?.init?.body))).toEqual({
      spaceId: "core",
      typeId: "task",
      title: "Platform task",
      parentKey: "AOS-20",
    });
  });

  test("global creation uses specialized absence fields", async () => {
    const calls = api({
      "GET /api/v1/absence/people": () => ({ status: 200, body: { items: [{ id: "u1", name: "Anna" }] } }),
      "POST /api/v1/tickets": () => ({ status: 201, body: ticket }),
    });
    const onDone = mount("create");
    await screen.findByRole("textbox");
    await userEvent.click(screen.getByLabelText("Type"));
    await userEvent.click(screen.getByRole("option", { name: "Absence" }));
    await waitFor(() => expect(screen.getByLabelText("Absent person")).toHaveTextContent("Anna"));
    expect(screen.queryByLabelText("New ticket title")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("First day away"), "2026-12-01");
    await userEvent.type(screen.getByLabelText("Last day away"), "2026-12-02");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(ticket, true));
    expect(JSON.parse(String(calls.find((call) => call.method === "POST")?.init?.body))).toEqual({
      spaceId: "core",
      typeId: "absence",
      title: "Absence",
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      people: { assigneeIds: ["u1"] },
      values: { absence_reason: "" },
    });
  });

  test("assigns with the displayed version and preserves navigation", async () => {
    const calls = api({ "POST /api/v1/tickets/AOS-1/assign-me": () => ({ status: 200, body: ticket }) });
    const onDone = mount("assign");
    await userEvent.click(await screen.findByRole("button", { name: "Assign to me" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(ticket, false));
    expect(JSON.parse(String(calls.find((call) => call.method === "POST")?.init?.body))).toEqual({ version: 7 });
  });

  test("denied assignment cannot submit", async () => {
    const calls = api();
    mount("assign", { ...ticket, permissions: { ...ticket.permissions, assign: false } });
    expect(screen.queryByRole("button", { name: "Assign to me" })).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("parent creation needs move permission while child creation does not", async () => {
    api();
    mount("parent", { ...ticket, permissions: { ...ticket.permissions, move: false } });
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/permission|access/i);
  });

  test("strict schemes expose only allowed destinations", async () => {
    api({
      "GET /api/v1/ticket-types/task/scheme?spaceId=core": () => ({
        status: 200,
        body: {
          strictOrder: true,
          statuses: [status("queue", "queue"), status("active", "in_progress"), status("done", "done")],
        },
      }),
    });
    mount("status");
    await screen.findByRole("option", { name: "active" });
    expect(screen.queryByRole("option", { name: "done" })).not.toBeInTheDocument();
  });

  test("requirements reflect the selected outcome before a request", async () => {
    const calls = api({
      "GET /api/v1/ticket-types/task/scheme?spaceId=core": () => ({
        status: 200,
        body: {
          strictOrder: false,
          statuses: [
            status("queue", "queue"),
            status("done", "done", {
              requirements: [{ kind: "comment", role: "assignees", outcome: "done" }],
            }),
          ],
        },
      }),
    });
    const withChecks = {
      ...ticket,
      outcome: null,
      workflowChecks: {
        goalOrMilestone: true,
        noBlockingBugs: true,
        bugReportComplete: true,
        comments: { assignees: false, tester: false },
      },
    };
    mount("status", withChecks);
    await screen.findByRole("option", { name: "Completed" });
    expect(screen.getByRole("button", { name: "Move" })).toBeDisabled();
    expect(
      screen.getByText(/This ticket has no assignee.*comment while the ticket is in this status/),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("server validation stays visible with human field names", async () => {
    api({
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [{ key: "due", name: "Due date" }] } }),
      "POST /api/v1/tickets/AOS-1/transition": () => ({
        status: 422,
        body: {
          status: 422,
          code: "transition_blocked",
          title: "Blocked",
          errors: [
            { field: "values.due", message: "Required" },
            { field: "comment.tester", message: "add a comment from the responsible role" },
          ],
        },
      }),
    });
    const onDone = mount("status");
    await screen.findByRole("option", { name: "Completed" });
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(await screen.findByText(/Due date/)).toBeInTheDocument();
    expect(screen.getByText(/No tester is assigned.*comment while the ticket is in this status/)).toBeInTheDocument();
    expect(screen.queryByText(/comment\.tester|responsible role/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Move to" })).toHaveValue("done");
    expect(onDone).not.toHaveBeenCalled();
  });

  test("status sends selected completion outcome", async () => {
    const calls = api({ "POST /api/v1/tickets/AOS-1/transition": () => ({ status: 200, body: ticket }) });
    const onDone = mount("status");
    await screen.findByRole("option", { name: "Completed" });
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(ticket, false));
    expect(JSON.parse(String(calls.find((call) => call.method === "POST")?.init?.body))).toEqual({
      version: 7,
      statusId: "done",
      outcome: "done",
    });
  });

  test("cancelling requires and sends a reason", async () => {
    const calls = api({ "POST /api/v1/tickets/AOS-1/cancel": () => ({ status: 200, body: ticket }) });
    const onDone = mount("status", { ...ticket, permissions: { ...ticket.permissions, closeWithoutCompletion: true } });
    const reason = await screen.findByLabelText("Reason for closing");
    const cancel = screen.getByRole("button", { name: "Close ticket" });
    expect(cancel).toBeDisabled();
    await userEvent.type(reason, "  No longer needed  ");
    await userEvent.click(cancel);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(ticket, false));
    expect(JSON.parse(String(calls.find((call) => call.method === "POST")?.init?.body))).toEqual({
      version: 7,
      reason: "No longer needed",
    });
  });

  test("a status grant alone does not offer cancellation in the palette", async () => {
    api();
    mount("status");
    await screen.findByRole("button", { name: "Move" });
    expect(screen.queryByLabelText("Reason for closing")).not.toBeInTheDocument();
  });
});
