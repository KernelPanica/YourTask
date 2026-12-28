import { Link, MemoryRouter, Route, Routes, useLocation, type Location } from "react-router-dom";
import { ticketBackground, ticketReturnBoard, TicketDrawer } from "../app/TicketDrawer";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BoardDrawer, useCompactBoard } from "../features/boards/BoardDrawer";
import { ColumnPager, columnStep } from "../features/boards/BoardNavigation";
import { I18nProvider } from "../i18n";

function ResponsiveBoard() {
  const container = useRef<HTMLElement>(null);
  const compact = useCompactBoard(container);
  return (
    <section ref={container}>
      <output aria-label="Board layout">{compact ? "compact" : "wide"}</output>
    </section>
  );
}
function ViewPanel() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>View</button>
      {open ? (
        <BoardDrawer title="Board view" closeLabel="Close view" onClose={() => setOpen(false)}>
          <input aria-label="Density" />
        </BoardDrawer>
      ) : null}
    </>
  );
}

describe("board drawers", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute("open", "");
        this.querySelector<HTMLButtonElement>("button")?.focus();
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    });
  });
  afterEach(() => {
    cleanup();
    document.body.style.overflow = "";
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
    vi.unstubAllGlobals();
  });
  test.each([true, false])("keeps view controls in a requested modal at compact=%s", (compact) => {
    vi.stubGlobal("matchMedia", () => ({ matches: compact, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<ViewPanel />);
    const opener = screen.getByRole("button", { name: "View" });
    opener.focus();
    expect(screen.queryByLabelText("Density")).not.toBeInTheDocument();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Board view" })).toContainElement(screen.getByLabelText("Density"));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Close view" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
  });
  test("measures board content rather than browser width and ignores hidden ancestors", () => {
    let resize: ResizeObserverCallback = () => {};
    const disconnect = vi.fn(),
      observe = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    const view = render(<ResponsiveBoard />);
    const setWidth = (width: number) =>
      act(() => resize([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(observe).toHaveBeenCalledOnce();
    setWidth(736);
    expect(screen.getByLabelText("Board layout")).toHaveTextContent("compact");
    setWidth(1180);
    expect(screen.getByLabelText("Board layout")).toHaveTextContent("wide");
    setWidth(992);
    expect(screen.getByLabelText("Board layout")).toHaveTextContent("compact");
    setWidth(0);
    expect(screen.getByLabelText("Board layout")).toHaveTextContent("compact");
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
  test("supports Escape cancellation, close button and opener focus restoration", () => {
    const close = vi.fn();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const view = render(
      <BoardDrawer title="Settings" closeLabel="Close settings" onClose={close}>
        <input aria-label="Name" />
      </BoardDrawer>,
    );
    expect(screen.getByRole("button", { name: "Close settings" })).toHaveFocus();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: false, cancelable: true }));
    expect(close).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(close).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
    opener.remove();
  });
  test("column pager uses track gutters, follows scroll and labels both boundary controls", () => {
    function Pager() {
      const area = useRef<HTMLDivElement>(null);
      return (
        <I18nProvider locale="en">
          <div ref={area} data-testid="track">
            <div className="board-head" style={{ columnGap: "20px" }} />
          </div>
          <ColumnPager area={area} count={3} />
        </I18nProvider>
      );
    }
    render(<Pager />);
    const track = screen.getByTestId("track");
    const head = track.querySelector(".board-head")!;
    Object.defineProperty(head, "scrollWidth", { configurable: true, value: 940 });
    expect(columnStep(track, 3)).toBe(320);
    expect(screen.getByRole("button", { name: "Previous column" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next column" }));
    expect(track.scrollLeft).toBe(320);
    fireEvent.scroll(track);
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    track.scrollLeft = 640;
    fireEvent.scroll(track);
    expect(screen.getByRole("button", { name: "Next column" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous column" }));
    expect(track.scrollLeft).toBe(320);
    expect(columnStep(track, 0)).toBe(0);
  });
});

function TicketRoutes() {
  const location = useLocation();
  const background = ticketBackground(location);
  return (
    <>
      <output aria-label="Current route">{location.pathname + location.search}</output>
      <Routes location={background ?? location}>
        <Route
          path="/boards/:id"
          element={
            <>
              <h1>Actual board location</h1>
              <Link to="/tickets/AOS-1" state={{ board: location }}>
                Open AOS-1
              </Link>
            </>
          }
        />
        <Route
          path="/tickets/:key"
          element={
            <>
              <h1>Canonical ticket page</h1>
              {ticketReturnBoard(location) ? (
                <Link to={ticketReturnBoard(location)!.pathname + ticketReturnBoard(location)!.search}>
                  Return to board
                </Link>
              ) : null}
            </>
          }
        />
      </Routes>
      {background ? (
        <TicketDrawer>
          {({ onDismiss, onExpand }) => (
            <>
              <h2>Ticket details</h2>
              <button onClick={onDismiss}>Close ticket</button>
              <button onClick={onExpand}>Expand ticket</button>
            </>
          )}
        </TicketDrawer>
      ) : null}
    </>
  );
}
test("board ticket route opens a drawer, closes back to board state and expands to its canonical page", async () => {
  render(
    <I18nProvider locale="en">
      <MemoryRouter initialEntries={["/boards/main?q=mine"]}>
        <TicketRoutes />
      </MemoryRouter>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("link", { name: "Open AOS-1" }));
  expect(await screen.findByRole("dialog", { name: "Ticket" })).toBeInTheDocument();
  expect(screen.getByLabelText("Current route")).toHaveTextContent("/tickets/AOS-1");
  expect(screen.getByRole("heading", { name: "Actual board location" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close ticket" }));
  expect(await screen.findByRole("link", { name: "Open AOS-1" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Current route")).toHaveTextContent("/boards/main?q=mine");
  fireEvent.click(screen.getByRole("link", { name: "Open AOS-1" }));
  fireEvent.click(await screen.findByRole("button", { name: "Expand ticket" }));
  expect(await screen.findByRole("heading", { name: "Canonical ticket page" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Current route")).toHaveTextContent("/tickets/AOS-1");
  fireEvent.click(screen.getByRole("link", { name: "Return to board" }));
  expect(await screen.findByRole("heading", { name: "Actual board location" })).toBeInTheDocument();
  expect(screen.getByLabelText("Current route")).toHaveTextContent("/boards/main?q=mine");
});
test("a direct ticket address is canonical and only board locations may act as drawer backgrounds", () => {
  render(
    <I18nProvider locale="en">
      <MemoryRouter initialEntries={["/tickets/AOS-1"]}>
        <TicketRoutes />
      </MemoryRouter>
    </I18nProvider>,
  );
  expect(screen.getByRole("heading", { name: "Canonical ticket page" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const current = {
    pathname: "/tickets/AOS-1",
    search: "",
    hash: "",
    key: "ticket",
    state: { board: { pathname: "/search" } },
  } as Location;
  expect(ticketBackground(current)).toBeUndefined();
  expect(
    ticketBackground({ ...current, pathname: "/people/AOS-1", state: { board: { pathname: "/boards/main" } } }),
  ).toBeUndefined();
});
