import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
export type ProcessTarget = {
  kind: "type" | "status" | "field";
  targetId: string;
  name?: string;
  canEdit?: boolean;
  spaceId?: string | null;
};
export type ProcessHint = ProcessTarget & { textRu: string; textEn: string; regulationUrl: string | null };
export function useProcessHints() {
  return useQuery({
    queryKey: ["process-hints"],
    queryFn: ({ signal }) =>
      api<{ items: ProcessHint[]; targets: (ProcessTarget & { name: string })[] }>("/api/v1/process-hints", { signal }),
  });
}
export function useSaveProcessHint() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, targetId, ...body }: ProcessHint) =>
      api<ProcessHint>(`/api/v1/process-hints/${kind}/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        body: JSON.stringify({ textRu: body.textRu, textEn: body.textEn, regulationUrl: body.regulationUrl }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["process-hints"] }),
  });
}
export function useDeleteProcessHint() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, targetId }: ProcessTarget) =>
      api<void>(`/api/v1/process-hints/${kind}/${encodeURIComponent(targetId)}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["process-hints"] }),
  });
}
