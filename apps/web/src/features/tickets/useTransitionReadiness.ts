import { useEffect, useState } from "react";
import type { TransitionReadiness } from "@yourtask/contracts";
import { api } from "../../api/client";

type Revision = { key: string; version: number; statusId: string };
/** Fetch only for an active interaction; a late response must never describe a newer card. */
export function useTransitionReadiness(ticket: Revision | null) {
  const key = ticket?.key;
  const version = ticket?.version;
  const statusId = ticket?.statusId;
  const identity = JSON.stringify([key, version, statusId]);
  const [result, setResult] = useState<{ identity: string; data?: TransitionReadiness; failed?: boolean } | null>(null);
  useEffect(() => {
    if (!key) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    void api<TransitionReadiness>(`/api/v1/tickets/${encodeURIComponent(key)}/transition-readiness`, {
      signal: controller.signal,
    }).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({
            identity,
            ...(data.version === version && data.statusId === statusId ? { data } : { failed: true }),
          });
      },
      () => {
        if (!controller.signal.aborted) setResult({ identity, failed: true });
      },
    );
    return () => controller.abort();
  }, [key, version, statusId, identity]);
  if (!ticket) return { phase: "idle" as const, data: undefined };
  if (result?.identity !== identity) return { phase: "loading" as const, data: undefined };
  return { phase: result.failed ? ("error" as const) : ("loaded" as const), data: result.data };
}
