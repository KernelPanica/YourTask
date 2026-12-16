import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Board,
  BoardTemplateParameterKind,
  BoardTemplateSummary,
  SpaceTemplateSummary,
} from "@yourtask/contracts";
import { api } from "./client";
import { boardKeys } from "./boards";
import { keys } from "./hooks";

export const boardTemplateKeys = {
  all: ["board-templates"] as const,
  list: (spaceId?: string) => ["board-templates", spaceId ?? "all"] as const,
};
export const spaceTemplateKeys = { all: ["space-templates"] as const };

type TemplateListOptions = { manualRefresh?: boolean; enabled?: boolean };

export function useBoardTemplates(spaceId?: string, options: TemplateListOptions = {}) {
  return useQuery({
    queryKey: boardTemplateKeys.list(spaceId),
    ...(options.manualRefresh ? { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } : {}),
    queryFn: ({ signal }) =>
      api<{ items: BoardTemplateSummary[] }>(
        `/api/v1/board-templates${spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : ""}`,
        { signal },
      ),
    enabled: options.enabled ?? Boolean(spaceId),
  });
}

export function useSaveBoardTemplate(boardId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; parameterKind?: BoardTemplateParameterKind | null }) =>
      api<BoardTemplateSummary>(`/api/v1/boards/${encodeURIComponent(boardId)}/templates`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (template) => client.invalidateQueries({ queryKey: boardTemplateKeys.list(template.spaceId) }),
  });
}

export function useUpdateBoardTemplate(spaceId: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (input: { id: string; version: number; sourceBoardId: string }) =>
      api<BoardTemplateSummary>(`/api/v1/board-templates/${encodeURIComponent(input.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ version: input.version, sourceBoardId: input.sourceBoardId }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: boardTemplateKeys.list(spaceId) }),
  });
}

export function useDeleteBoardTemplate(spaceId: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (id: string) => api<void>(`/api/v1/board-templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: boardTemplateKeys.list(spaceId) }),
  });
}

export function useInstantiateBoardTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      name: string;
      spaceId?: string | null;
      requestId: string;
      version: number;
      parameterId?: string;
    }) =>
      api<Board>(`/api/v1/board-templates/${encodeURIComponent(input.id)}/instantiate`, {
        method: "POST",
        body: JSON.stringify({
          name: input.name,
          spaceId: input.spaceId,
          requestId: input.requestId,
          version: input.version,
          ...(input.parameterId ? { parameterId: input.parameterId } : {}),
        }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: boardKeys.all }),
  });
}

export function useSpaceTemplates(enabled: boolean, options: TemplateListOptions = {}) {
  return useQuery({
    queryKey: spaceTemplateKeys.all,
    ...(options.manualRefresh ? { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } : {}),
    queryFn: ({ signal }) => api<{ items: SpaceTemplateSummary[] }>("/api/v1/space-templates", { signal }),
    enabled,
  });
}

export function useSaveSpaceTemplate(spaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      api<SpaceTemplateSummary>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/templates`, {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: spaceTemplateKeys.all }),
  });
}

export function useUpdateSpaceTemplate() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (input: { id: string; version: number; sourceSpaceId: string }) =>
      api<SpaceTemplateSummary>(`/api/v1/space-templates/${encodeURIComponent(input.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ version: input.version, sourceSpaceId: input.sourceSpaceId }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: spaceTemplateKeys.all }),
  });
}

export function useDeleteSpaceTemplate() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (id: string) => api<void>(`/api/v1/space-templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: spaceTemplateKeys.all }),
  });
}

export function useInstantiateSpaceTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name: string; requestId: string }) =>
      api<{ id: string; slug: string; name: string }>(
        `/api/v1/space-templates/${encodeURIComponent(input.id)}/instantiate`,
        { method: "POST", body: JSON.stringify({ name: input.name, requestId: input.requestId }) },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.spaces });
      void client.invalidateQueries({ queryKey: boardKeys.all });
    },
  });
}
