import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BoardDrawer, BoardViewTools, useCompactBoard } from "../features/boards/BoardDrawer";

function ResponsiveBoard() {
  const container = useRef<HTMLElement>(null);
  const compact = useCompactBoard(container);
  return (
    <section ref={container}>
      <BoardViewTools compact={compact} open={false} title="View" closeLabel="Close" onClose={() => {}}>
        <input aria-label="Inline density" />
      </BoardViewTools>
    </section>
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

  test("keeps mobile controls out of the card area until requested", () => {
    const props = { compact: true, title: "View & filters", closeLabel: "Close", onClose: vi.fn() };
    const view = render(
      <BoardViewTools {...props} open={false}>
        <input aria-label="Density" />
      </BoardViewTools>,
    );
    expect(screen.queryByLabelText("Density")).not.toBeInTheDocument();
    view.rerender(
      <BoardViewTools {...props} open>
        <input aria-label="Density" />
      </BoardViewTools>,
    );
    expect(screen.getByRole("dialog", { name: "View & filters" })).toContainElement(screen.getByLabelText("Density"));
    expect(document.body.style.overflow).toBe("hidden");
  });

  test("preserves inline desktop controls", () => {
    render(
      <BoardViewTools compact={false} open={false} title="View" closeLabel="Close" onClose={() => {}}>
        <input aria-label="Density" />
      </BoardViewTools>,
    );
    expect(screen.getByLabelText("Density")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("moves controls out of narrow board content and restores them when the sidebar leaves enough room", () => {
    let resize: ResizeObserverCallback = () => {};
    const disconnect = vi.fn();
    const observe = vi.fn();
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
    // A wide browser can still have only 736px available beside navigation.
    const view = render(<ResponsiveBoard />);
    const setWidth = (width: number) =>
      act(() => resize([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(observe).toHaveBeenCalledOnce();
    setWidth(736);
    expect(screen.queryByLabelText("Inline density")).not.toBeInTheDocument();
    setWidth(1180);
    expect(screen.getByLabelText("Inline density")).toBeVisible();
    setWidth(992);
    expect(screen.queryByLabelText("Inline density")).not.toBeInTheDocument();
    // A hidden ancestor must not overwrite the last usable layout measurement.
    setWidth(0);
    expect(screen.queryByLabelText("Inline density")).not.toBeInTheDocument();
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
});
