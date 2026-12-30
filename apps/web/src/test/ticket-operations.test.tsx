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
function mount(
  child: React.ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
) {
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
    "POST /api/v1/consolidation/capabilities": (init) => {
      const keys = JSON.parse(String(init?.body)).selection.keys ?? [];
      return {
        status: 200,
        body: {
          count: keys.length,
          maximum: 200,
          selectionDigest: "a".repeat(64),
          items: keys.map((key: string) => ({ key, title: key, typeId: "task" })),
          allowed: {
            transfer: true,
            parents: true,
            clone: true,
            edit: true,
            merge: true,
            archive: true,
            unarchive: true,
            trash: true,
            restore: true,
          },
        },
      };
    },
    "POST /api/v1/consolidation/preview": () => ({
      status: 200,
      body: {
        id: "reviewed-plan",
        count: 2,
        affected: 2,
        items: [
          { key: "AOS-1", title: "One", version: 3 },
          { key: "AOS-2", title: "Two", version: 7 },
        ],
        changes: [],
      },
    }),
    "POST /api/v1/consolidation/reviewed-plan/confirm": () => ({
      status: 200,
      body: { id: "reviewed-plan", keys: ["AOS-1", "AOS-2"], undoAvailable: true },
    }),
    "GET /api/v1/tickets/AOS-1": () => ({ status: 200, body: ticket("AOS-1", 3) }),
    "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: ticket("AOS-2", 7) }),
    ...extra,
  });
}

function selectAction(name: string) {
  fireEvent.click(screen.getByRole("button", { name: /^Action · / }));
  fireEvent.click(screen.getByRole("button", { name }));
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

  test("bulk priority previews exact keys and server versions before a separate atomic confirmation", async () => {
    let body: unknown;
    const clear = vi.fn();
    const calls = routes({
      "POST /api/v1/consolidation/preview": (init) => {
        body = JSON.parse(String(init?.body));
        return {
          status: 200,
          body: {
            id: "reviewed-plan",
            count: 2,
            affected: 2,
            items: [
              { key: "AOS-1", title: "One", version: 3 },
              { key: "AOS-2", title: "Two", version: 7 },
            ],
          },
        };
      },
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={clear} />);
    selectAction("Priority");
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    const apply = screen.getByRole("button", { name: "Change selected (2)" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    fireEvent.click(await screen.findByRole("button", { name: "Preview package" }));
    await screen.findByText(/One/);
    expect(calls.some((c) => c.path.endsWith("/confirm"))).toBe(false);
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm this exact package" }));
    await screen.findByText("Package applied: 2");
    expect(body).toMatchObject({
      selection: { keys: ["AOS-1", "AOS-2"], expectedDigest: "a".repeat(64) },
      action: { kind: "edit", patch: { priority: "high" } },
    });
    expect(calls.filter((c) => c.path.endsWith("/confirm"))).toHaveLength(1);
    expect(calls.some((c) => c.path === "/api/v1/tickets/bulk")).toBe(false);
  });

  test("one read-only ticket disables edits for the entire selection", async () => {
    routes({ "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: ticket("AOS-2", 7, false) }) });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    selectAction("Priority");
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Move to trash" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Change selected (2)" })).toBeDisabled();
  });

  test("parent replacement is reviewed before confirming the complete selection", async () => {
    let body: unknown;
    const calls = routes({
      "POST /api/v1/consolidation/preview": (init) => {
        body = JSON.parse(String(init?.body));
        return { status: 200, body: { id: "reviewed-plan", count: 2, affected: 2, items: [] } };
      },
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} parent onClear={() => {}} />);
    selectAction("Replace all parents");
    fireEvent.change(screen.getByLabelText("Replace all parents"), { target: { value: "aos-9" } });
    const apply = screen.getByRole("button", { name: "Change selected (2)" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    fireEvent.click(await screen.findByRole("button", { name: "Preview package" }));
    expect(calls.some((c) => c.path.endsWith("/confirm"))).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm this exact package" }));
    await screen.findByText("Package applied: 2");
    expect(body).toMatchObject({
      selection: { keys: ["AOS-1", "AOS-2"] },
      action: { kind: "parents", mode: "replace", parentKey: "AOS-9" },
    });
    expect(calls.some((c) => c.path === "/api/v1/tickets/move")).toBe(false);
  });

  test("reviewed bulk clone retries the same confirmed plan after a lost response", async () => {
    const previews: unknown[] = [];
    let attempts = 0;
    const calls = routes({
      "POST /api/v1/consolidation/preview": (init) => {
        previews.push(JSON.parse(String(init?.body)));
        return { status: 200, body: { id: "reviewed-plan", count: 2, affected: 2, items: [] } };
      },
      "POST /api/v1/consolidation/reviewed-plan/confirm": () =>
        ++attempts === 1
          ? { status: 500, body: { code: "internal_error", title: "Try again" } }
          : { status: 200, body: { id: "reviewed-plan", keys: ["AOS-21", "AOS-22"], undoAvailable: true } },
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    selectAction("Clone ticket");
    fireEvent.click(screen.getByLabelText("Include descendants"));
    fireEvent.click(screen.getByLabelText("Include links"));
    const apply = screen.getByRole("button", { name: "Clone selected (2)" });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    fireEvent.click(await screen.findByRole("button", { name: "Preview package" }));
    const confirm = await screen.findByRole("button", { name: "Confirm this exact package" });
    fireEvent.click(confirm);
    await screen.findByRole("alert");
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await screen.findByRole("link", { name: "AOS-21" })).toHaveAttribute("href", "/tickets/AOS-21");
    expect(previews).toHaveLength(1);
    expect(previews[0]).toMatchObject({ action: { kind: "clone", children: true, links: true } });
    expect(calls.filter((c) => c.path.endsWith("/confirm"))).toHaveLength(2);
    expect(calls.some((c) => c.path === "/api/v1/tickets/bulk/clone")).toBe(false);
  });

  test("bulk clone is disabled when one selected ticket has masked fields", async () => {
    routes({
      "GET /api/v1/tickets/AOS-2": () => ({ status: 200, body: { ...ticket("AOS-2", 7), masked: ["budget"] } }),
    });
    mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={() => {}} />);
    selectAction("Clone ticket");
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

  test("legacy pending bulk clone recovery survives remount with new ticket versions and selection order", async () => {
    const original = {
      tickets: [
        { key: "AOS-1", version: 3 },
        { key: "AOS-2", version: 7 },
      ],
      children: true,
      links: false,
      requestId: "legacy-pending-request",
    };
    sessionStorage.setItem(
      `yourtask:pending:v1:${encodeURIComponent(meFixture().user.id)}:bulk-clone:${JSON.stringify(["AOS-1", "AOS-2"])}`,
      JSON.stringify({ fingerprint: "legacy", body: original }),
    );
    const bodies: unknown[] = [];
    routes({
      "GET /api/v1/tickets/AOS-1": () => ({ status: 200, body: ticket("AOS-1", 10) }),
      "POST /api/v1/tickets/bulk/clone": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { status: 200, body: { items: [ticket("AOS-21", 1)] } };
      },
    });
    mount(<BulkActions keys={["AOS-2", "AOS-1"]} onClear={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry pending bulk clone" }));
    expect(await screen.findByRole("link", { name: "AOS-21" })).toBeInTheDocument();
    expect(bodies).toEqual([original]);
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

test("command preview requires explicit exclusion and a new preview before applying the entire selection", async () => {
  const apply = vi.fn(() => ({ status: 200, body: { items: [], undoAvailable: true, operationId: "batch-1" } }));
  const undo = vi.fn(() => ({ status: 200, body: { items: [] } }));
  const calls = routes({
    "POST /api/v1/tickets/bulk/preview": (body) => ({
      status: 200,
      body: {
        ready: (JSON.parse(String(body?.body)) as { keys: string[] }).keys.length === 1,
        items: [
          {
            key: "AOS-1",
            version: 3,
            before: { priority: "low", assignees: [] },
            after: { priority: "high", assignees: ["Anna"] },
          },
          ...((JSON.parse(String(body?.body)) as { keys: string[] }).keys.includes("AOS-2")
            ? [{ key: "AOS-2", error: "forbidden" }]
            : []),
        ],
      },
    }),
    "POST /api/v1/tickets/bulk": apply,
    "POST /api/v1/tickets/bulk/batch-1/undo": undo,
  });
  const clear = vi.fn();
  mount(<BulkActions keys={["AOS-1", "AOS-2"]} onClear={clear} />);
  selectAction("Command");
  fireEvent.change(await screen.findByLabelText("Command"), { target: { value: "priority high assignee me" } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  await screen.findByRole("button", { name: "Apply batch (2)" });
  expect(preview).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(preview);
  await waitFor(() => expect(preview).toHaveAttribute("aria-pressed", "false"));
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Apply batch/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Command")).toHaveValue("priority high assignee me");
  expect(calls.filter((call) => call.path.endsWith("/bulk/preview"))).toHaveLength(1);
  fireEvent.click(preview);
  const blocked = await screen.findByRole("button", { name: "Apply batch (2)" });
  expect(blocked).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Exclude AOS-2" }));
  expect(screen.queryByRole("button", { name: /Apply batch/ })).not.toBeInTheDocument();
  fireEvent.click(preview);
  const confirm = await screen.findByRole("button", { name: "Apply batch (1)" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByText(/Anna/)).toBeInTheDocument();
  fireEvent.click(confirm);
  await waitFor(() => expect(clear).toHaveBeenCalledOnce());
  expect(apply).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole("button", { name: "Undo batch" }));
  await waitFor(() => expect(undo).toHaveBeenCalledOnce());
  await screen.findByText("Batch undone. Changes are retained in history.");
});

test("command network retry retains the same reviewed keys, versions and request id and reports each applied row", async () => {
  const bodies: string[] = [];
  const clear = vi.fn();
  routes({
    "POST /api/v1/tickets/bulk/preview": () => ({
      status: 200,
      body: {
        ready: true,
        items: [
          {
            key: "AOS-1",
            version: 3,
            before: { priority: "normal", assignees: [], status: "Backlog" },
            after: { priority: "high", assignees: [], status: "Backlog" },
          },
        ],
      },
    }),
    "POST /api/v1/tickets/bulk": (init) => {
      bodies.push(String(init?.body));
      if (bodies.length === 1) throw new TypeError("Synthetic lost response");
      return { status: 200, body: { items: [], undoAvailable: false } };
    },
  });
  mount(<BulkActions keys={["AOS-1"]} onClear={clear} />);
  selectAction("Command");
  fireEvent.change(await screen.findByLabelText("Command"), { target: { value: "priority high" } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const apply = await screen.findByRole("button", { name: "Apply batch (1)" });
  fireEvent.click(apply);
  await screen.findByText(/The outcome is unconfirmed/);
  await waitFor(() => expect(apply).toBeEnabled());
  expect(clear).not.toHaveBeenCalled();
  fireEvent.click(apply);
  await waitFor(() => expect(clear).toHaveBeenCalledOnce());
  expect(bodies).toHaveLength(2);
  expect(JSON.parse(bodies[1]!)).toEqual(JSON.parse(bodies[0]!));
  expect(screen.getByRole("region", { name: "Atomic package result" })).toHaveTextContent("AOS-1: Applied");
});

test("preview distinguishes already matching values, resets on edit and never applies on Enter", async () => {
  const existing = { priority: "high", status: "To Do", assignees: ["Anna"] };
  const calls = routes({
    "GET /api/v1/tickets/AOS-1": () => ({
      status: 200,
      body: { ...ticket("AOS-1", 3), title: "Already done", people: { assignees: [{ id: "u1", name: "Anna" }] } },
    }),
    "POST /api/v1/tickets/bulk/preview": () => ({
      status: 200,
      body: { ready: true, items: [{ key: "AOS-1", version: 3, before: existing, after: existing }] },
    }),
  });
  mount(<BulkActions keys={["AOS-1"]} onClear={vi.fn()} />);
  selectAction("Command");
  const input = await screen.findByLabelText("Command");
  fireEvent.change(input, { target: { value: 'status "To Do" priority high assignee me' } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  expect(calls.some((call) => call.path.endsWith("/bulk/preview"))).toBe(false);
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("No changes");
  expect(screen.getByRole("button", { name: "Apply batch (1)" })).toBeDisabled();
  expect(screen.getByRole("row")).toHaveTextContent("Unchanged");
  expect(screen.getByRole("row")).not.toHaveTextContent("→");
  fireEvent.change(input, { target: { value: "priority low" } });
  expect(screen.queryByRole("region", { name: "Command preview" })).toBeNull();
  expect(preview).toHaveAttribute("aria-expanded", "false");
  expect(calls.filter((call) => call.path.endsWith("/bulk/preview"))).toHaveLength(1);
  expect(calls.some((call) => call.path.endsWith("/tickets/bulk"))).toBe(false);
});

test("preview uses the actual assignee id when two accounts have the same display name", async () => {
  const namesakes = { priority: "normal", status: "Backlog", assignees: ["Anna"] };
  routes({
    "GET /api/v1/tickets/AOS-1": () => ({
      status: 200,
      body: { ...ticket("AOS-1", 3), people: { assignees: [{ id: "different", name: "Anna" }] } },
    }),
    "POST /api/v1/tickets/bulk/preview": () => ({
      status: 200,
      body: { ready: true, items: [{ key: "AOS-1", version: 3, before: namesakes, after: namesakes }] },
    }),
  });
  mount(<BulkActions keys={["AOS-1"]} onClear={vi.fn()} />);
  selectAction("Command");
  fireEvent.change(await screen.findByLabelText("Command"), { target: { value: "assignee me" } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  await screen.findByText("1 of 1 will change");
  expect(screen.getByRole("row")).toHaveTextContent("Anna");
  expect(screen.getByRole("button", { name: "Apply batch (1)" })).toBeEnabled();
});

test("ticket refresh keeps the preview, pauses writes, and hides it on loss of bulk rights", async () => {
  const before = { priority: "normal", status: "Backlog", assignees: [] };
  const calls = routes({
    "POST /api/v1/tickets/bulk/preview": () => ({
      status: 200,
      body: { ready: true, items: [{ key: "AOS-1", version: 3, before, after: { ...before, priority: "high" } }] },
    }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(<BulkActions keys={["AOS-1"]} onClear={vi.fn()} />, client);
  selectAction("Command");
  const input = await screen.findByLabelText("Command");
  fireEvent.change(input, { target: { value: "priority high" } });
  const preview = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const apply = await screen.findByRole("button", { name: "Apply batch (1)" });
  expect(apply).toBeEnabled();
  expect(screen.getByRole("row")).toHaveTextContent("normal → high");
  expect(screen.getByRole("row")).not.toHaveTextContent("Backlog");
  let finish!: (r: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = client.invalidateQueries({ queryKey: ["tickets", "one", "AOS-1"] });
  await waitFor(() => expect(apply).toBeDisabled());
  expect(input).toHaveValue("priority high");
  expect(preview).toHaveAttribute("aria-pressed", "true");
  await act(async () => {
    finish(Response.json(ticket("AOS-1", 3)));
    await refresh;
  });
  await waitFor(() => expect(apply).toBeEnabled());
  const revoked = ticket("AOS-1", 3);
  revoked.permissions.bulk = false;
  await act(async () => {
    client.setQueryData(["tickets", "one", "AOS-1"], revoked);
  });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Command preview" })).toBeNull());
  expect(calls.some((call) => call.path.endsWith("/tickets/bulk"))).toBe(false);
});

test("a failed command preview can be retried without editing or writing any tickets", async () => {
  let attempts = 0;
  const before = { priority: "normal", status: "Backlog", assignees: [] };
  const calls = routes({
    "POST /api/v1/tickets/bulk/preview": () =>
      ++attempts === 1
        ? { status: 500, body: { code: "internal_error" } }
        : {
            status: 200,
            body: {
              ready: true,
              items: [{ key: "AOS-1", version: 3, before, after: { ...before, priority: "high" } }],
            },
          },
  });
  mount(<BulkActions keys={["AOS-1"]} onClear={vi.fn()} />);
  selectAction("Command");
  fireEvent.change(await screen.findByLabelText("Command"), { target: { value: "priority high" } });
  const button = screen.getByRole("button", { name: "Preview" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await screen.findByRole("alert");
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: /Apply batch/ })).toBeNull();
  fireEvent.click(button);
  await screen.findByText("1 of 1 will change");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(attempts).toBe(2);
  expect(calls.some((call) => call.path.endsWith("/tickets/bulk"))).toBe(false);
});
