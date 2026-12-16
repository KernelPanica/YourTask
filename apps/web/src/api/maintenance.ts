import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";

export interface MaintenanceStatus {
  enabled: boolean;
  canManage: boolean;
  manual: boolean;
  backup: boolean;
  message: string;
}

export const maintenanceKey = ["maintenance"] as const;
export const maintenanceEvent = "yourtask:maintenance";

export function useMaintenanceStatus() {
  return useQuery({
    queryKey: maintenanceKey,
    queryFn: ({ signal }) => api<MaintenanceStatus>("/api/v1/maintenance", { signal, cache: "no-store" }),
    retry: false,
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export function useSetMaintenance() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api<MaintenanceStatus>("/api/v1/admin/maintenance", {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: (status) => client.setQueryData(maintenanceKey, status),
  });
}
