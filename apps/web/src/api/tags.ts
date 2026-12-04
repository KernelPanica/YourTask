import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

export function useTags(query = "", enabled = true) {
  return useQuery({
    queryKey: ["tags", query],
    queryFn: ({ signal }) =>
      api<{ items: string[]; canManage: boolean }>(`/api/v1/tags?q=${encodeURIComponent(query)}`, { signal }),
    enabled,
  });
}

export function useReplaceTag() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { from: string; to: string }) =>
      api<{ name: string; changed: number }>("/api/v1/tags/replace", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries(),
  });
}
