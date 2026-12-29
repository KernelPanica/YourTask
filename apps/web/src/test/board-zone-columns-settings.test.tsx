import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_BOARD_PREFS, type BoardZone, type BoardZoneInput } from "@yourtask/contracts";
import { BoardSettings } from "../features/boards/BoardSettings";
import type { LoadedBoard } from "../api/boards";
import { I18nProvider } from "../i18n";
import { mockApi } from "./utils";

const initialZone: BoardZone = {
  id: "production",
  name: "Production",
  parentId: null,
  position: 0,
  statuses: ["Test"],
  wipLimit: 3,
  color: "#112233",
  bindings: [
    {
      label: "Test",
      ids: ["s-test", "b-test"],
      personal: [
        { typeId: "story", name: "Test" },
        { typeId: "bug", name: "Test" },
      ],
    },
  ],
};
function board(zones = [initialZone]): LoadedBoard {
  return {
    board: {
      id: "mine",
      name: "My board",
      kind: "mine",
      owner: { kind: "person", userId: "me" },
      canEdit: true,
      query: "",
      lanes: "none",
      sort: "manual",
      doneDays: 14,
      chips: [],
      tqlLanes: [],
      tqlChips: [],
      zones,
    },
    prefs: DEFAULT_BOARD_PREFS,
    cards: [],
    schemes: {},
    hiddenDone: 0,
    dimensions: [],
    laneHits: {},
    chipHits: {},
    refine: null,
    tookMs: 1,
    overflow: 0,
  };
}
function editor(data: LoadedBoard, close = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <MemoryRouter>
          <BoardSettings data={data} onClose={close} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
function mockCatalog(onSave: (zones: BoardZoneInput[]) => LoadedBoard["board"]) {
  return mockApi({
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types/schemes/status-names": () => ({
      status: 200,
      body: {
        items: [
          { typeId: "story", typeName: "Story", statuses: ["Test"], statusIds: ["s-test"] },
          { typeId: "bug", typeName: "Bug", statuses: ["Test"], statusIds: ["b-test"] },
        ],
      },
    }),
    "PUT /api/v1/boards/mine/zones": (init) => ({ status: 200, body: onSave(JSON.parse(String(init?.body)).zones) }),
  });
}
async function openZone() {
  fireEvent.click(screen.getByRole("tab", { name: "Zones" }));
  fireEvent.click(screen.getByRole("button", { name: /^Production/ }));
  return screen.findByRole("button", { name: "Split by type: Test" });
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("personal board split saves verified IDs and group metadata, then reopens and merges", async () => {
  let persisted = board().board;
  const calls = mockCatalog((zones) => {
    // The API reconstructs personal aliases; clients only submit verified IDs.
    persisted = {
      ...persisted,
      zones: zones.map((zone, position) => ({
        ...zone,
        position,
        wipLimit: zone.wipLimit ?? null,
        bindings: (zone.bindings ?? []).map((binding) => ({
          ...binding,
          personal: binding.ids.map((id) => ({ typeId: id === "s-test" ? "story" : "bug", name: "Test" })),
        })),
      })),
    };
    return persisted;
  });
  const view = editor(board());
  fireEvent.click(await openZone());
  const merge = screen.getByRole("button", { name: "Merge columns: Test" });
  await waitFor(() => expect(merge).toHaveFocus());
  expect(screen.getByText("Level 3 columns · 2")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save zones" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1));
  const payload = JSON.parse(String(calls.find((call) => call.method === "PUT")!.init?.body));
  expect(payload.zones[0].bindings).toEqual([
    { label: "Test · Story", ids: ["s-test"], groupLabel: "Test" },
    { label: "Test · Bug", ids: ["b-test"], groupLabel: "Test" },
  ]);
  await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
  view.unmount();
  editor({ ...board(), board: persisted });
  fireEvent.click(screen.getByRole("tab", { name: "Zones" }));
  fireEvent.click(screen.getByRole("button", { name: /^Production/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Merge columns: Test" }));
  expect(screen.getByText("Level 3 columns · 1")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Test" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Save zones" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2));
  expect(persisted.zones[0]).toMatchObject({
    statuses: ["Test"],
    wipLimit: 3,
    color: "#112233",
    bindings: [{ label: "Test", ids: ["s-test", "b-test"] }],
  });
});

test("draft split never changes the loaded board or saves before an explicit save", async () => {
  const original = board();
  const before = structuredClone(original);
  const calls = mockCatalog(() => original.board);
  editor(original);
  fireEvent.click(await openZone());
  expect(screen.getByRole("button", { name: "Merge columns: Test" })).toBeInTheDocument();
  expect(original).toEqual(before);
  expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  cleanup();
  editor(original);
  expect(await openZone()).toBeInTheDocument();
});
