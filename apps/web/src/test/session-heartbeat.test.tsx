import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { useSessionHeartbeat } from "../app/useSessionHeartbeat";
import { mockApi } from "./utils";

test("a session can save during grace; expiry retains the draft and fences its writes", async () => {
  document.documentElement.lang = "en";
  let resolveExpiry: (value: Response) => void = () => {};
  const calls = mockApi({
    "GET /api/session/heartbeat": () => ({
      status: 503,
      body: {
        state: "degraded",
        sessionId: "fixture-task-session",
        expiresAt: Date.now() + 1500,
      },
    }),
    "POST /save": () => ({ status: 200, body: { saved: true } }),
  });
  const register = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === "/api/session/heartbeat")
      return new Promise((resolve) => {
        resolveExpiry = resolve;
      });
    return register(input, init);
  });
  function Editor() {
    useSessionHeartbeat("fixture");
    return <textarea data-session-draft aria-label="Draft" defaultValue="Keep these changes" />;
  }
  render(<Editor />);
  const buffer = screen.getByRole("textbox", { name: "Draft" });
  fireEvent.input(buffer, { target: { value: "Local draft" } });
  resolveExpiry(
    Response.json(
      {
        state: "degraded",
        sessionId: "fixture-task-session",
        expiresAt: Date.now() + 500,
      },
      { status: 503 },
    ),
  );
  await screen.findByRole("timer");
  await expect(api("/save", { method: "POST" })).resolves.toEqual({ saved: true });
  await waitFor(() => expect(screen.queryByRole("timer")).toBeNull());
  expect(buffer).toHaveValue("Local draft");
  expect(buffer).toHaveAttribute("readonly");
  await expect(api("/save", { method: "POST" })).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
  expect(calls.filter((call) => call.path === "/save")).toHaveLength(1);
});
