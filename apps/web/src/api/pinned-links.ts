import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PinnedLink } from "@yourtask/contracts";
import { api } from "./client";

export function usePinnedLinks(kind: "space" | "board", id?: string) {
  return useQuery({
    queryKey: ["pinned-links", kind, id],
    queryFn: ({ signal }) =>
      api<{ items: PinnedLink[] }>(
        `/api/v1/${kind === "space" ? "spaces" : "boards"}/${encodeURIComponent(id!)}/pinned-links`,
        { signal },
      ),
    enabled: Boolean(id),
  });
}

export function useCreatePinnedLink(kind: "space" | "board", id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string; url: string }) =>
      api<PinnedLink>(`/api/v1/${kind === "space" ? "spaces" : "boards"}/${encodeURIComponent(id)}/pinned-links`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["pinned-links", kind, id] }),
  });
}

export function useDeletePinnedLink(kind: "space" | "board", id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (linkId: string) =>
      api<void>(`/api/v1/pinned-links/${encodeURIComponent(linkId)}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["pinned-links", kind, id] }),
  });
}
