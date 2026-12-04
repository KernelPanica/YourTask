import { StrictMode, useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useRecordSubmission, type RecordSubmissionOutcome } from "@yourworkspace/ui";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it("uses a synchronous guard and retries an unchanged controlled draft after an API error", async () => {
  const first = deferred<string>();
  const create = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue("TASK-1");
  const view = renderHook(() => {
    const [draft, setDraft] = useState({ title: "Release", spaceId: "production" });
    return {
      draft,
      setDraft,
      submission: useRecordSubmission({ draft, create, errorMessage: () => "Could not save. Retry." }),
    };
  });
  let attempt!: Promise<RecordSubmissionOutcome<unknown>>;
  await act(async () => {
    attempt = view.result.current.submission.submit();
    expect(await view.result.current.submission.submit()).toEqual({ status: "ignored" });
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(view.result.current.submission.pending).toBe(true);
  await act(async () => {
    first.reject(new Error("offline"));
    await attempt;
  });
  expect(view.result.current.submission.pending).toBe(false);
  expect(view.result.current.submission.error).toBe("Could not save. Retry.");
  expect(view.result.current.draft).toEqual({ title: "Release", spaceId: "production" });
  act(() => view.result.current.submission.dismissError());
  expect(view.result.current.submission.error).toBeNull();
  await act(async () => {
    await view.result.current.submission.submit();
  });
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0]![0]).toEqual(create.mock.calls[1]![0]);
  expect(view.result.current.submission.status).toBe("success");
  expect(view.result.current.submission.result).toBe("TASK-1");
});

it("validates the latest controlled values before creating", async () => {
  const create = vi.fn().mockResolvedValue("TASK-2");
  const view = renderHook(
    ({ title }) =>
      useRecordSubmission({
        draft: { title },
        validate: (draft) => (draft.title.trim() ? null : "Title required"),
        create,
      }),
    { initialProps: { title: "" } },
  );
  await act(async () => {
    expect(await view.result.current.submit()).toEqual({ status: "invalid", message: "Title required" });
  });
  expect(create).not.toHaveBeenCalled();
  expect(view.result.current.error).toBe("Title required");
  view.rerender({ title: "Updated title" });
  await act(async () => {
    await view.result.current.submit();
  });
  expect(create.mock.calls[0]![0]).toEqual({ title: "Updated title" });
});

it("keeps successful creation locked even when async completion fails", async () => {
  const completion = deferred<void>();
  const create = vi.fn().mockResolvedValue("TASK-3");
  const onSuccess = vi.fn(() => completion.promise);
  const view = renderHook(() => useRecordSubmission({ draft: { title: "Release" }, create, onSuccess }));
  let attempt!: Promise<RecordSubmissionOutcome<unknown>>;
  await act(async () => {
    attempt = view.result.current.submit();
  });
  expect(view.result.current.pending).toBe(true);
  expect(view.result.current.status).toBe("success");
  const failure = new Error("Navigation failed");
  await act(async () => {
    completion.reject(failure);
    expect(await attempt).toEqual({ status: "success", result: "TASK-3", completionError: failure });
  });
  expect(view.result.current.pending).toBe(false);
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.completionError).toBe(failure);
  await act(async () => {
    expect(await view.result.current.submit()).toEqual({ status: "ignored" });
  });
  expect(create).toHaveBeenCalledTimes(1);
  act(() => view.result.current.reset());
  expect(view.result.current.status).toBe("idle");
  expect(view.result.current.result).toBeUndefined();
});

it("aborts on unmount and skips late callbacks even when the transport ignores cancellation", async () => {
  const gate = deferred<string>();
  let signal!: AbortSignal;
  const create = vi.fn((_draft, context: { signal: AbortSignal }) => {
    signal = context.signal;
    return gate.promise;
  });
  const onSuccess = vi.fn();
  const view = renderHook(() => useRecordSubmission({ draft: { title: "Keep" }, create, onSuccess }), {
    wrapper: StrictMode,
  });
  let attempt!: Promise<RecordSubmissionOutcome<unknown>>;
  act(() => {
    attempt = view.result.current.submit();
  });
  view.unmount();
  expect(signal.aborted).toBe(true);
  gate.resolve("late");
  expect(await attempt).toEqual({ status: "cancelled" });
  expect(onSuccess).not.toHaveBeenCalled();
});

it("reset suppresses an old failure without clearing a newer pending attempt", async () => {
  const old = deferred<string>();
  const latest = deferred<string>();
  const create = vi
    .fn()
    .mockImplementationOnce(() => old.promise)
    .mockImplementationOnce(() => latest.promise);
  const view = renderHook(() => useRecordSubmission({ draft: {}, create }));
  let first!: Promise<RecordSubmissionOutcome<unknown>>;
  let second!: Promise<RecordSubmissionOutcome<unknown>>;
  act(() => {
    first = view.result.current.submit();
  });
  act(() => view.result.current.reset());
  act(() => {
    second = view.result.current.submit();
  });
  await act(async () => {
    old.reject(new Error("stale"));
    expect(await first).toEqual({ status: "cancelled" });
  });
  expect(view.result.current.pending).toBe(true);
  expect(view.result.current.error).toBeNull();
  await act(async () => {
    latest.resolve("new");
    await second;
  });
  expect(view.result.current.result).toBe("new");
});

it("contains formatter failures, prevents form defaults and releases a failed attempt", async () => {
  const create = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("TASK-4");
  const view = renderHook(() =>
    useRecordSubmission({
      draft: {},
      create,
      errorMessage: () => {
        throw new Error("translation unavailable");
      },
    }),
  );
  const preventDefault = vi.fn();
  await act(async () => {
    await view.result.current.submit({ preventDefault });
  });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(view.result.current.error).toBe("Could not create the record. Try again.");
  await act(async () => {
    await view.result.current.submit();
  });
  expect(view.result.current.status).toBe("success");
});
