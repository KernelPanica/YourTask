import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

export interface Milestone {
  id: string;
  ticketKey: string;
  title: string;
  pinnedAt: string;
  canManage: boolean;
}

const path = (spaceId: string) => `/api/v1/spaces/${encodeURIComponent(spaceId)}/milestones`;

export function useMilestones(spaceId: string, ticketKey?: string) {
  return useQuery({
    queryKey: ["milestones", spaceId, ticketKey ?? "all"],
    queryFn: ({ signal }) =>
      api<{ items: Milestone[]; canManage: boolean }>(
        path(spaceId) + (ticketKey ? `?ticketKey=${encodeURIComponent(ticketKey)}` : ""),
        { signal },
      ),
    enabled: Boolean(spaceId),
  });
}

export function useMilestoneAction(spaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ ticketKey, remove }: { ticketKey: string; remove: boolean }): Promise<Milestone | void> =>
      remove
        ? api<void>(`${path(spaceId)}/${encodeURIComponent(ticketKey)}`, { method: "DELETE" })
        : api<Milestone>(path(spaceId), { method: "POST", body: JSON.stringify({ ticketKey }) }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["milestones", spaceId] }),
  });
}
