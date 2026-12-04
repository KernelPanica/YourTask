import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SharedWorkView } from "@yourtask/contracts";
import { api } from "./client";

export const sharedWorkKeys = {
  all: ["shared-work"] as const,
  one: (key: string) => ["shared-work", key] as const,
};

export function useSharedWork(key: string) {
  return useQuery({
    queryKey: sharedWorkKeys.one(key),
    queryFn: ({ signal }) => api<SharedWorkView>(`/api/v1/tickets/${encodeURIComponent(key)}/shared`, { signal }),
    enabled: Boolean(key),
  });
}

export function useConfigureSharedWork(key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { version: number; coordinatorId: string | null; teamIds: string[] }) =>
      api<SharedWorkView>(`/api/v1/tickets/${encodeURIComponent(key)}/shared`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries(),
  });
}

export function useCreateSharedParts(key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { version: number; teamIds: string[]; typeId?: string }) =>
      api<SharedWorkView>(`/api/v1/tickets/${encodeURIComponent(key)}/shared/parts`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => client.invalidateQueries(),
  });
}
