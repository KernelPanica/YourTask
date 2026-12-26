import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { useSessionHeartbeat } from "../app/useSessionHeartbeat";
import { mockApi } from "./utils";

test("one rejected request does not end a login confirmed by heartbeat or replay the write", async () => {
  const calls = mockApi({
    "POST /upstream": () => ({ status: 401, body: { code: "unauthenticated" } }),
    "GET /still-here": () => ({ status: 200, body: { ok: true } }),
  });
  function Page() {
    const expired = useSessionHeartbeat("fixture");
    return <p>{expired ? "locked" : "working"}</p>;
  }
  render(<Page />);
  await act(async () => {
    await expect(api("/upstream", { method: "POST" })).rejects.toMatchObject({ status: 401 });
  });
  expect(screen.getByText("working")).toBeVisible();
  await expect(api("/still-here")).resolves.toEqual({ ok: true });
  expect(calls.filter((c) => c.path === "/upstream")).toHaveLength(1);
});

test("a session can save during grace; server rejection retains the draft and fences its writes", async () => {
  vi.useFakeTimers();
  document.documentElement.lang = "en";
  const deadline = Date.now() + 1500;
  let rejected = false;
  const calls = mockApi({
    "GET /api/session/heartbeat": () =>
      rejected
        ? { status: 401, body: { state: "expired" } }
        : {
            status: 503,
            body: {
              code: "IDENTITY_UNAVAILABLE",
              state: "degraded",
              sessionId: "fixture-task-session",
              expiresAt: deadline,
            },
          },
    "POST /save": () => ({ status: 200, body: { saved: true } }),
  });
  function Editor() {
    useSessionHeartbeat("fixture");
    return <textarea data-session-draft aria-label="Draft" defaultValue="Keep these changes" />;
  }
  try {
    render(<Editor />);
    const buffer = screen.getByRole("textbox", { name: "Draft" });
    fireEvent.input(buffer, { target: { value: "Local draft" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("timer")).toBeVisible();
    await expect(api("/save", { method: "POST" })).resolves.toEqual({ saved: true });

    // Passing the local deadline alone cannot prove that the server revoked a session.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.queryByRole("timer")).toBeNull();
    expect(buffer).not.toHaveAttribute("readonly");
    expect(screen.getByRole("status")).toHaveTextContent("The connection to the server is unstable");

    rejected = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Your session ended");
    expect(buffer).toHaveValue("Local draft");
    expect(buffer).toHaveAttribute("readonly");
    await expect(api("/save", { method: "POST" })).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    expect(calls.filter((call) => call.path === "/save")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
