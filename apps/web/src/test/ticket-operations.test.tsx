import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
import type { Space, Ticket } from "@yourtask/contracts";
import { BulkActions } from "../features/tickets/BulkActions";
import { MergeTicket } from "../features/tickets/MergeTicket";
import { CloneTicket } from "../features/tickets/CloneTicket";
import { I18nProvider } from "../i18n";
import { allPermissions, mockApi } from "./utils";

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
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create clone" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Create clone" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[0]).toMatchObject({ version: 3, children: true, links: true, requestId: expect.any(String) });
    expect(bodies[1]).toEqual(bodies[0]);
  });
});
