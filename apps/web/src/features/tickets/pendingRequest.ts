import { useState } from "react";
import { api } from "../../api/client";
import { useMe } from "../../api/hooks";

type Pending<B> = { fingerprint: string; body: B & { requestId: string } };

/** Tab-local retry journal. Store before sending; only an acknowledged response completes it. */
export function usePendingRequest<B extends object>(resource: string) {
  const actor = useMe().data?.user.id;
  const [, refresh] = useState(0);
  const storageKey = actor ? `yourtask:pending:v1:${encodeURIComponent(actor)}:${resource}` : null;
  const read = (): Pending<B> | null => {
    if (!storageKey) return null;
    try {
      const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Pending<B> | null;
      return value && typeof value.fingerprint === "string" && typeof value.body?.requestId === "string" ? value : null;
    } catch {
      return null;
    }
  };
  const pending = read();
  return {
    ready: Boolean(actor),
    pending: pending?.body ?? null,
    async send<T>(path: string, body: B, recover: boolean): Promise<T> {
      if (!storageKey) throw new Error("An authenticated actor is required");
      const previous = read();
      const fingerprint = JSON.stringify(body);
      if (recover && !previous) throw new Error("Pending request is unavailable");
      const entry =
        previous && (recover || previous.fingerprint === fingerprint)
          ? previous
          : { fingerprint, body: { ...body, requestId: crypto.randomUUID() } };
      // A storage failure stops the request: sending without a durable retry ID is unsafe.
      sessionStorage.setItem(storageKey, JSON.stringify(entry));
      refresh((value) => value + 1);
      const result = await api<T>(path, { method: "POST", body: JSON.stringify(entry.body) });
      if (read()?.body.requestId === entry.body.requestId) sessionStorage.removeItem(storageKey);
      refresh((value) => value + 1);
      return result;
    },
  };
}
