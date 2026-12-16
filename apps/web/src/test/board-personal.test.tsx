import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BoardBacklog } from "../features/boards/BoardBacklog";
import { DEFAULT_PERSONAL, parsePersonal, personalKey, useBoardPersonal } from "../features/boards/board-personal";
import type { BoardCard } from "@yourtask/contracts";
const mocks = vi.hoisted(() => ({
  filters: { data: { items: [] as { id: string; name: string; query: string }[] }, isError: false },
  search: vi.fn(),
}));
vi.mock("../api/hooks", () => ({
  useFilters: () => mocks.filters,
  useSearch: (...args: unknown[]) => mocks.search(...args),
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ locale: "en" }) }));
vi.mock("../features/directory/shared", () => ({ useErrorText: () => () => "Error" }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe("personal board preferences", () => {
  test("validates stored fields and recovers from malformed storage", () => {
    expect(parsePersonal("oops")).toEqual(DEFAULT_PERSONAL);
    expect(parsePersonal('{"cardFields":["assignees","secret"],"cardColor":"unsafe"}')).toMatchObject({
      cardFields: ["assignees"],
      cardColor: "none",
    });
  });
  test("restores choice and isolates account and board changes", () => {
    function Demo({ user, board }: { user: string; board: string }) {
      const [value, set] = useBoardPersonal(user, board);
      return <button onClick={() => set({ backlogOpen: !value.backlogOpen })}>{String(value.backlogOpen)}</button>;
    }
    const view = render(<Demo user="a" board="one" />);
    fireEvent.click(screen.getByRole("button"));
    expect(JSON.parse(localStorage.getItem(personalKey("a", "one"))!).backlogOpen).toBe(true);
    view.rerender(<Demo user="b" board="one" />);
    expect(screen.getByRole("button")).toHaveTextContent("false");
    view.rerender(<Demo user="a" board="two" />);
    expect(screen.getByRole("button")).toHaveTextContent("false");
    view.rerender(<Demo user="a" board="one" />);
    expect(screen.getByRole("button")).toHaveTextContent("true");
  });
});

describe("saved-filter backlog", () => {
  const personal = { ...DEFAULT_PERSONAL, backlogOpen: true, backlogFilterId: "saved" };
  const props = {
    personal,
    onChange: vi.fn(),
    cards: [] as BoardCard[],
    readOnly: false,
    onDrag: vi.fn(),
    onDragEnd: vi.fn(),
    onMove: vi.fn(),
  };
  test("never executes an inaccessible saved ID or displays cached results", () => {
    mocks.filters.data.items = [];
    mocks.search.mockReturnValue({ data: { total: 1, items: [{ id: "old", key: "OLD-1", title: "Stale result" }] } });
    render(
      <MemoryRouter>
        <BoardBacklog {...props} />
      </MemoryRouter>,
    );
    expect(mocks.search).toHaveBeenLastCalledWith("", undefined, 100);
    expect(screen.queryByText(/Stale result/)).not.toBeInTheDocument();
  });
  test("uses current filter query and offers move only for movable board cards", () => {
    mocks.filters.data.items = [{ id: "saved", name: "Queue", query: "status = Backlog" }];
    mocks.search.mockReturnValue({
      data: {
        total: 2,
        items: [
          { id: "inside", key: "T-1", title: "On board" },
          { id: "outside", key: "T-2", title: "Other" },
        ],
      },
    });
    const card = { id: "inside", key: "T-1", canMove: true } as BoardCard;
    const view = render(
      <MemoryRouter>
        <BoardBacklog {...props} cards={[card]} />
      </MemoryRouter>,
    );
    expect(mocks.search).toHaveBeenLastCalledWith("status = Backlog", undefined, 100);
    expect(screen.getAllByRole("button", { name: "Move" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(props.onMove).toHaveBeenCalledWith(card, expect.any(HTMLElement));
    view.rerender(
      <MemoryRouter>
        <BoardBacklog {...props} cards={[card]} readOnly />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "Move" })).not.toBeInTheDocument();
  });
  test("hides results from previous query during a filter change", () => {
    mocks.filters.data.items = [{ id: "saved", name: "Queue", query: "status = Backlog" }];
    mocks.search.mockReturnValue({
      isPlaceholderData: true,
      data: { total: 1, items: [{ id: "old", key: "OLD-1", title: "Previous query" }] },
    });
    render(
      <MemoryRouter>
        <BoardBacklog {...props} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Previous query/)).not.toBeInTheDocument();
  });
});
