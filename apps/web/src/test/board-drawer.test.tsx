import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BoardDrawer, BoardViewTools } from "../features/boards/BoardDrawer";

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
