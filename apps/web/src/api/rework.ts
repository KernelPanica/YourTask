import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BugDecision, ReworkBug, ReworkView } from "@yourtask/contracts";
import { api } from "./client";

export const reworkKeys = {
  all: ["rework"] as const,
  one: (key: string) => ["rework", key] as const,
  mine: ["rework", "mine"] as const,
};

export function useRework(key: string, enabled = true) {
  return useQuery({
    queryKey: reworkKeys.one(key),
    queryFn: ({ signal }) => api<ReworkView>(`/api/v1/tickets/${encodeURIComponent(key)}/rework`, { signal }),
    enabled: enabled && Boolean(key),
  });
}

export function useMyRework(enabled = true) {
  return useQuery({
    queryKey: reworkKeys.mine,
    queryFn: ({ signal }) => api<{ items: ReworkBug[] }>("/api/v1/rework/mine", { signal }),
    enabled,
  });
}

type ReworkMutation =
  | { action: "owner"; version: number; ownerId: string | null }
  | { action: "report"; version: number; title: string; evidence: string; severity?: string }
  | { action: "decision"; version: number; decision: BugDecision; assigneeIds?: string[] }
  | { action: "fix"; version: number }
  | { action: "reject"; version: number; comment: string }
  | { action: "close"; version: number; comment: string };

/** Every action refreshes the same tickets, boards and notifications used elsewhere in the UI. */
export function useReworkAction(key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ action, ...body }: ReworkMutation) => {
      const suffix = action === "owner" ? "owner" : action === "report" ? "test-bugs" : `rework/${action}`;
      return api<unknown>(`/api/v1/tickets/${encodeURIComponent(key)}/${suffix}`, {
        method: action === "owner" ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => client.invalidateQueries(),
  });
}
