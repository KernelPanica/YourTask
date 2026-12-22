import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Space, Ticket } from "@yourtask/contracts";
import { BulkActions, useBulkSelection } from "../features/tickets/BulkActions";
import { MergeTicket } from "../features/tickets/MergeTicket";
import { CloneTicket } from "../features/tickets/CloneTicket";
import { I18nProvider } from "../i18n";
import { allPermissions, meFixture, mockApi } from "./utils";

const ticket = (key: string, version: number, editable = true) =>
  ({
    key,
    version,
    spaceId: "s1",
    typeId: "task",
    masked: [],
    permissions: { ...allPermissions, edit: editable },
  }) as unknown as Ticket;
const space = { id: "s1", rights: ["bulk", "create", "edit", "move"] } as Space;
function mount(child: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <MemoryRouter>{child}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
function routes(extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture() }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [space] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/search/vocabulary": () => ({ status: 200, body: { values: { status: [] } } }),
    "GET /api/v1/tickets/AOS-1": () => ({ status: 200, body: ticket("AOS-1", 3) }),
    "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: ticket("AOS-2", 7) }),
    ...extra,
  });
}

describe("ticket operations", () => {
  beforeEach(() => sessionStorage.clear());
  test("selection loads each ticket once, uses branch bulk rights and refreshes grants", async () => {
    const counts = [0, 0, 0];
    let permitted = true;
    routes({
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [{ ...space, rights: [] }] } }),
      ...Object.fromEntries(
        counts.map((_, index) => [
          `GET /api/v1/tickets/AOS-${index + 1}`,
          () => {
            counts[index] = (counts[index] ?? 0) + 1;
            const item = ticket(`AOS-${index + 1}`, 1);
            item.permissions.bulk = index < 2 && permitted;
            return { status: 200, body: item };
          },
        ]),
      ),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(({ keys }) => useBulkSelection(keys), {
      initialProps: { keys: ["AOS-1"] },
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.can("edit")).toBe(true));
    rerender({ keys: ["AOS-1", "AOS-2"] });
    await waitFor(() => expect(result.current.can("edit")).toBe(true));
    rerender({ keys: ["AOS-1", "AOS-2", "AOS-3"] });
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    expect(result.current.can("edit")).toBe(false);
    expect(counts).toEqual([1, 1, 1]);
    rerender({ keys: ["AOS-2", "AOS-1"] });
    await waitFor(() => expect(result.current.can("edit")).toBe(true));
    expect(counts).toEqual([1, 1, 1]);
    permitted = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["tickets"] });
    });
    await waitFor(() => expect(result.current.can("edit")).toBe(false));
    expect(counts).toEqual([2, 2, 1]);
  });

  test("failed selected ticket fails closed and exposes the error", async () => {
    routes({ "GET /api/v1/tickets/AOS-2": () => ({ status: 403, body: { code: "forbidden", title: "Denied" } }) });
    const client = new QueryClient();
    const { result } = renderHook(() => useBulkSelection(["AOS-1", "AOS-2"]), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.tickets.error).toBeTruthy());
    expect(result.current.can("edit")).toBe(false);
  });

  test("bulk priority sends one request with every selected ticket version", async () => {
    let body: unknown;
    const clear = vi.fn();
    routes({
      "POST /api/v1/tickets/bulk": (init) => {
        body = JSON.parse(String(init?.body));
        return { status: 200, body: { items: [] } };
      },
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={clear} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "priority" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Change selected (2)" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Change selected (2)" }));
    await waitFor(() => expect(clear).toHaveBeenCalledOnce());
    expect(body).toEqual({ keys: ["AOS-1", "AOS-2"], versions: { "AOS-1": 3, "AOS-2": 7 }, priority: "high" });
  });

  test("one read-only ticket disables edits for the entire selection", async () => {
    routes({ "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: ticket("AOS-2", 7, false) }) });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "priority" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Move to trash" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Change selected (2)" })).toBeDisabled();
  });

  test("parent replacement uses one move request for the entire selection", async () => {
    let body: unknown;
    const clear = vi.fn();
    routes({
      "POST /api/v1/tickets/move": (init) => {
        body = JSON.parse(String(init?.body));
        return { status: 200, body: { items: [] } };
      },
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} parent onClear={clear} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "parent" } });
    fireEvent.change(screen.getByLabelText("Replace all parents"), { target: { value: "aos-9" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Change selected (2)" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Change selected (2)" }));
    await waitFor(() => expect(clear).toHaveBeenCalledOnce());
    expect(body).toEqual({ keys: ["AOS-1", "AOS-2"], toParentKey: "AOS-9" });
  });

  test("bulk clone retries one atomic versioned request and links the resulting copies", async () => {
    const bodies: Record<string, unknown>[] = [];
    routes({
      "POST /api/v1/tickets/bulk/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1
          ? { status: 500, body: { code: "internal_error", title: "Try again" } }
          : { status: 200, body: { items: [ticket("AOS-21", 1), ticket("AOS-22", 1)] } };
      },
    });
    const clear = vi.fn();
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={clear} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "clone" } });
    fireEvent.click(screen.getByLabelText("Include descendants"));
    fireEvent.click(screen.getByLabelText("Include links"));
    const apply = screen.getByRole("button", { name: "Clone selected (2)" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    expect(await screen.findByRole("link", { name: "AOS-21" })).toHaveAttribute("href", "/tickets/AOS-21");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({
      tickets: [
        { key: "AOS-1", version: 3 },
        { key: "AOS-2", version: 7 },
      ],
      children: true,
      links: true,
      requestId: expect.any(String),
    });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(clear).toHaveBeenCalledOnce();
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]?.requestId).not.toBe(bodies[0]?.requestId);
  });

  test("bulk clone is disabled when one selected ticket has masked fields", async () => {
    routes({
      "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: { ...ticket("AOS-2", 7), masked: ["budget"] } }),
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "clone" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Move to trash" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Clone selected (2)" })).toBeDisabled();
  });

  test("merge reviews comma/newline duplicates and submits their fetched versions atomically", async () => {
    const bodies: Record<string, unknown>[] = [];
    routes({
      "GET /api/v1/tickets/AOS-3": () => ({ status: 200, body: ticket("AOS-3", 11) }),
      "POST /api/v1/tickets/AOS-1/merge": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { status: 200, body: ticket("AOS-1", 4) };
      },
    });
    mount(<MergeTicket ticket={ticket("AOS-1", 3)} />);
    fireEvent.click(screen.getByRole("button", { name: "Merge duplicates" }));
    fireEvent.change(screen.getByLabelText("Duplicate keys (comma or newline separated)"), {
      target: { value: "aos-2,\nAOS-3, AOS-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review duplicates" }));
    const apply = await screen.findByRole("button", { name: "Merge 2 into AOS-1" });
    await waitFor(() => expect(apply).toBeEnabled());
    expect(bodies).toHaveLength(0);
    fireEvent.click(apply);
    expect(await screen.findByText("Duplicates merged into AOS-1.")).toBeInTheDocument();
    expect(bodies).toEqual([
      {
        version: 3,
        duplicates: [
          { key: "AOS-2", version: 7 },
          { key: "AOS-3", version: 11 },
        ],
        requestId: expect.any(String),
      },
    ]);
  });

  test("merge refuses a duplicate without exact edit permission", async () => {
    const calls = routes({ "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: ticket("AOS-2", 7, false) }) });
    mount(<MergeTicket ticket={ticket("AOS-1", 3)} />);
    fireEvent.click(screen.getByRole("button", { name: "Merge duplicates" }));
    fireEvent.change(screen.getByLabelText("Duplicate keys (comma or newline separated)"), {
      target: { value: "AOS-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review duplicates" }));
    expect(await screen.findByRole("button", { name: "Merge 1 into AOS-1" })).toBeDisabled();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("clone options send source version and reuse request id after a failed response", async () => {
    const bodies: Record<string, unknown>[] = [];
    routes({
      "POST /api/v1/tickets/AOS-1/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { status: 500, body: { code: "internal_error", title: "Try again" } };
      },
    });
    mount(<CloneTicket ticket={ticket("AOS-1", 3)} space={space} />);
    fireEvent.click(screen.getByRole("button", { name: "Clone ticket" }));
    fireEvent.click(screen.getByLabelText("Include descendants"));
    fireEvent.click(screen.getByLabelText("Include links"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create clone" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create clone" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[0]).toMatchObject({ version: 3, children: true, links: true, requestId: expect.any(String) });
    expect(bodies[1]).toEqual(bodies[0]);
  });
  test("clone recovers the original body after a complete remount and source version change", async () => {
    const bodies: Record<string, unknown>[] = [];
    routes({
      "POST /api/v1/tickets/AOS-1/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1
          ? { status: 500, body: { code: "internal_error" } }
          : { status: 200, body: ticket("AOS-21", 1) };
      },
    });
    const first = mount(<CloneTicket ticket={ticket("AOS-1", 3)} space={space} />);
    fireEvent.click(screen.getByRole("button", { name: "Clone ticket" }));
    fireEvent.click(screen.getByLabelText("Include links"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create clone" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await screen.findByRole("alert");
    expect(sessionStorage.length).toBe(1);
    first.unmount();
    mount(<CloneTicket ticket={ticket("AOS-1", 9)} space={space} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry pending clone" }));
    await waitFor(() => expect(sessionStorage.length).toBe(0));
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[1]).toMatchObject({ version: 3, links: true });
    fireEvent.click(screen.getByRole("button", { name: "Clone ticket" }));
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]?.requestId).not.toBe(bodies[1]?.requestId);
  });

  test("bulk clone recovery survives remount with new ticket versions and selection order", async () => {
    const bodies: Record<string, unknown>[] = [];
    let version = 3;
    routes({
      "GET /api/v1/tickets/AOS-1": () => ({ status: 200, body: ticket("AOS-1", version) }),
      "POST /api/v1/tickets/bulk/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1
          ? { status: 500, body: { code: "internal_error" } }
          : { status: 200, body: { items: [ticket("AOS-21", 1)] } };
      },
    });
    const first = mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "clone" } });
    fireEvent.click(screen.getByLabelText("Include descendants"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Clone selected (2)" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Clone selected (2)" }));
    await screen.findByRole("alert");
    first.unmount();
    version = 10;
    mount(<BulkActions keys={["AOS-2", "AOS-1"]} onClear={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry pending bulk clone" }));
    expect(await screen.findByRole("link", { name: "AOS-21" })).toBeInTheDocument();
    expect(bodies[1]).toEqual(bodies[0]);
    expect(sessionStorage.length).toBe(0);
  });

  test("merge recovery replays the original body without previewing already merged duplicates", async () => {
    const bodies: Record<string, unknown>[] = [];
    let committed = false;
    const calls = routes({
      "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: committed ? ticket("AOS-1", 4) : ticket("AOS-2", 7) }),
      "POST /api/v1/tickets/AOS-1/merge": (init) => {
        expect(sessionStorage.length).toBe(1);
        bodies.push(JSON.parse(String(init?.body)));
        committed = true;
        if (bodies.length === 1) throw new TypeError("Response lost after commit");
        return { status: 200, body: ticket("AOS-1", 4) };
      },
    });
    const first = mount(<MergeTicket ticket={ticket("AOS-1", 3)} />);
    fireEvent.click(screen.getByRole("button", { name: "Merge duplicates" }));
    fireEvent.change(screen.getByLabelText("Duplicate keys (comma or newline separated)"), {
      target: { value: "AOS-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review duplicates" }));
    const apply = await screen.findByRole("button", { name: "Merge 1 into AOS-1" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await screen.findByRole("alert");
    first.unmount();
    const previewCount = calls.filter((call) => call.path === "/api/v1/tickets/AOS-2").length;
    mount(<MergeTicket ticket={ticket("AOS-1", 4)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry pending merge" }));
    expect(await screen.findByText("Duplicates merged into AOS-1.")).toBeInTheDocument();
    expect(bodies[1]).toEqual(bodies[0]);
    expect(calls.filter((call) => call.path === "/api/v1/tickets/AOS-2")).toHaveLength(previewCount);
    expect(sessionStorage.length).toBe(0);
  });

  test("pending requests are isolated by actor and changed options allocate a new id", async () => {
    let actor = "u1";
    const bodies: Record<string, unknown>[] = [];
    routes({
      "GET /api/v1/me": () => ({ status: 200, body: { ...meFixture(), user: { ...meFixture().user, id: actor } } }),
      "POST /api/v1/tickets/AOS-1/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { status: 500, body: { code: "internal_error" } };
      },
    });
    const first = mount(<CloneTicket ticket={ticket("AOS-1", 3)} />);
    fireEvent.click(screen.getByRole("button", { name: "Clone ticket" }));
    const create = screen.getByRole("button", { name: "Create clone" });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByLabelText("Include links"));
    fireEvent.click(create);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.requestId).not.toBe(bodies[0]?.requestId);
    first.unmount();
    actor = "u2";
    mount(<CloneTicket ticket={ticket("AOS-1", 3)} />);
    fireEvent.click(screen.getByRole("button", { name: "Clone ticket" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create clone" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Retry pending clone" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]?.requestId).not.toBe(bodies[1]?.requestId);
    expect(sessionStorage.length).toBe(2);
  });
});

test("command preview requires confirmation and only sends eligible versions", async () => {
  const apply = vi.fn(() => ({ status: 200, body: { items: [] } }));
  const calls = routes({
    "POST /api/v1/tickets/bulk/preview": () => ({
      status: 200,
      body: {
        items: [
          {
            key: "AOS-1",
            version: 3,
            before: { priority: "low", assignees: [] },
            after: { priority: "high", assignees: ["Anna"] },
          },
          { key: "AOS-2", error: "forbidden" },
        ],
      },
    }),
    "POST /api/v1/tickets/bulk": apply,
  });
  const clear = vi.fn();
  mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={clear} />);
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: "command" } });
  fireEvent.change(await screen.findByLabelText("Command"), { target: { value: "priority high assignee me" } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  await screen.findByRole("button", { name: "Apply to eligible (1/2)" });
  expect(preview).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(preview);
  await waitFor(() => expect(preview).toHaveAttribute("aria-pressed", "false"));
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Apply to eligible/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Command")).toHaveValue("priority high assignee me");
  expect(calls.filter((call) => call.path.endsWith("/bulk/preview"))).toHaveLength(1);
  fireEvent.click(preview);
  const confirm = await screen.findByRole("button", { name: "Apply to eligible (1/2)" });
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByText(/Anna/)).toBeInTheDocument();
  fireEvent.click(confirm);
  await waitFor(() => expect(clear).toHaveBeenCalledOnce());
  expect(apply).toHaveBeenCalledOnce();
});
