import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

export interface BackupSettings {
  enabled: boolean;
  hourUtc: number;
  retentionDays: number;
  configured: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  nextRunAt: string | null;
  destinationLabel: string | null;
}

export type BackupPatch = Pick<BackupSettings, "enabled" | "hourUtc" | "retentionDays">;
const key = ["admin-backup"];

export function useBackupSettings(enabled: boolean) {
  return useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<BackupSettings>("/api/v1/admin/backup", { signal }),
    enabled,
    refetchInterval: (query) => (query.state.data?.running ? 2000 : false),
  });
}

export function useSaveBackupSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (settings: BackupPatch) =>
      api<BackupSettings>("/api/v1/admin/backup", { method: "PATCH", body: JSON.stringify(settings) }),
    onSuccess: (settings) => client.setQueryData(key, settings),
  });
}

export function useRunBackup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api<BackupSettings>("/api/v1/admin/backup/run", { method: "POST" }),
    onSuccess: (settings) => client.setQueryData(key, settings),
  });
}
