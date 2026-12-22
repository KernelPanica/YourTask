import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PARENT_SUGGESTIONS_DEADLINE_MS, type ParentSuggestionInput } from "@yourtask/contracts";
import { ParentSuggestions, useParentSuggestions } from "../features/tickets/ParentSuggestions";
import { I18nProvider } from "../i18n";
import { api, setCsrfToken } from "../api/client";

const input = { spaceId: "space-core", typeId: "type-task", title: "Database migration" };
const item = {
  key: "AOS-20",
  title: "Database platform",
  reasons: ["textual_match", "similar_children", "same_team", "same_stream"],
};
function Harness({ draft = input, enabled = true }: { draft?: ParentSuggestionInput; enabled?: boolean }) {
  const suggestions = useParentSuggestions(draft, enabled);
  return (
    <I18nProvider locale="en">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void api("/api/v1/tickets", {
            method: "POST",
            body: JSON.stringify({ ...draft, ...(suggestions.parentKey ? { parentKey: suggestions.parentKey } : {}) }),
          });
        }}
      >
        <ParentSuggestions suggestions={suggestions} />
        <button type="submit">Create</button>
      </form>
    </I18nProvider>
  );
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function finish(request: ReturnType<typeof deferred>, items = [item]) {
  await act(async () => {
    request.resolve(Response.json({ items }));
  });
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  setCsrfToken(null);
});

describe("optional parent suggestions", () => {
  test("hard UI deadline includes debounce, aborts request and ignores late success", async () => {
    const request = deferred();
    const fetch = vi.spyOn(globalThis, "fetch").mockReturnValue(request.promise);
    render(<Harness />);
    await advance(250);
    const signal = fetch.mock.calls[0]![1]!.signal!;
    await advance(PARENT_SUGGESTIONS_DEADLINE_MS - 251);
    expect(screen.getByRole("status")).toHaveTextContent("Checking");
    await advance(1);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await finish(request);
    expect(screen.queryByText("AOS-20")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create" })).toBeEnabled();
  });

  test("context change immediately hides selection and ignores stale responses", async () => {
    const old = deferred();
    const current = deferred();
    const fetch = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const view = render(<Harness />);
    await advance(250);
    view.rerender(<Harness draft={{ ...input, spaceId: "another-space" }} />);
    expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    await advance(250);
    await finish(old);
    expect(screen.queryByText("AOS-20")).not.toBeInTheDocument();
    await finish(current);
    fireEvent.click(screen.getByRole("button", { name: /AOS-20/ }));
    expect(screen.getByRole("button", { name: /AOS-20/ })).toHaveAttribute("aria-pressed", "true");
    view.rerender(<Harness draft={{ ...input, typeId: "another-type" }} />);
    expect(screen.queryByText("AOS-20")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear selected parent" })).not.toBeInTheDocument();
  });

  test("a response delivered past the deadline also ends loading before the timer runs", async () => {
    const request = deferred();
    vi.spyOn(globalThis, "fetch").mockReturnValue(request.promise);
    render(<Harness />);
    await advance(250);
    vi.setSystemTime(Date.now() + PARENT_SUGGESTIONS_DEADLINE_MS);
    await finish(request);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText("AOS-20")).not.toBeInTheDocument();
  });

  test("cancel unmount aborts; explicit hierarchy context suppresses requests", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockReturnValue(deferred().promise);
    const view = render(<Harness />);
    await advance(250);
    view.unmount();
    expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    render(<Harness enabled={false} />);
    await advance(3000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("creation proceeds while suggestions are pending with normal CSRF", async () => {
    setCsrfToken("csrf-test");
    const request = deferred();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((path) =>
        String(path).endsWith("parent-suggestions")
          ? request.promise
          : Promise.resolve(Response.json({ key: "AOS-21" })),
      );
    render(<Harness />);
    await advance(250);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]![0]).toBe("/api/v1/tickets");
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual(input);
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get("x-yourtask-csrf")).toBe("csrf-test");
  });

  test("selection survives editing the title, submits parentKey and can be cleared", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((path) =>
        Promise.resolve(
          Response.json(String(path).endsWith("parent-suggestions") ? { items: [item] } : { key: "AOS-21" }),
        ),
      );
    const view = render(<Harness />);
    await advance(250);
    expect(screen.getByText(/Similar child tickets/)).toHaveTextContent(
      "Similar text · Similar child tickets · Same team · Same stream",
    );
    fireEvent.click(screen.getByRole("button", { name: /AOS-20/ }));
    const draft = { ...input, title: "Database migration plan" };
    view.rerender(<Harness draft={draft} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
    });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual({ ...draft, parentKey: "AOS-20" });
    fireEvent.click(screen.getByRole("button", { name: "Clear selected parent" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
    });
    expect(JSON.parse(String(fetch.mock.calls[2]![1]!.body))).toEqual(draft);
  });
});
