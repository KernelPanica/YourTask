import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useTransitionReadiness } from "../features/tickets/useTransitionReadiness";

test("readiness is lazy, single per interaction, aborted on close, and ignores late responses", async () => {
  const requests: { resolve(value: Response): void; signal?: AbortSignal | null | undefined }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(
    (_input, init) => new Promise((resolve) => requests.push({ resolve, signal: init?.signal })),
  );
  const ticket = { key: "AOS-1", version: 3, statusId: "backlog" };
  const { result, rerender } = renderHook(({ active }) => useTransitionReadiness(active), {
    initialProps: { active: null as typeof ticket | null },
  });
  expect(requests).toHaveLength(0);
  rerender({ active: ticket });
  expect(requests).toHaveLength(1);
  rerender({ active: { ...ticket } });
  expect(requests).toHaveLength(1);
  rerender({ active: null });
  expect(requests[0]!.signal?.aborted).toBe(true);
  await act(async () => requests[0]!.resolve(Response.json({ version: 3, statusId: "backlog", choices: [] })));
  expect(result.current.phase).toBe("idle");
  rerender({ active: { ...ticket, version: 4 } });
  await act(async () => requests[1]!.resolve(Response.json({ version: 3, statusId: "backlog", choices: [] })));
  await waitFor(() => expect(result.current.phase).toBe("error"));
  expect(result.current.data).toBeUndefined();
});

test("a failed preview never reports ready and reopening fetches a fresh preview", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ version: 1, statusId: "open", choices: [] }));
  const active = { key: "AOS-2", version: 1, statusId: "open" };
  const { result, rerender } = renderHook(({ ticket }) => useTransitionReadiness(ticket), {
    initialProps: { ticket: active as typeof active | null },
  });
  await waitFor(() => expect(result.current.phase).toBe("error"));
  expect(result.current.data).toBeUndefined();
  rerender({ ticket: null });
  rerender({ ticket: active });
  await waitFor(() => expect(result.current.phase).toBe("loaded"));
  expect(fetch).toHaveBeenCalledTimes(2);
});
