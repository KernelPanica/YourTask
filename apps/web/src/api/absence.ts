import { useQuery } from "@tanstack/react-query";
import type { PersonRef } from "@yourtask/contracts";
import { api } from "./client";

export function useAbsencePeople(enabled = true) {
  return useQuery({
    queryKey: ["absence", "people"],
    queryFn: ({ signal }) => api<{ items: PersonRef[] }>("/api/v1/absence/people", { signal }),
    enabled,
  });
}

export function useAbsenceCapacityFields() {
  return useQuery({
    queryKey: ["absence", "capacity-fields"],
    queryFn: ({ signal }) => api<{ keys: string[] }>("/api/v1/absence/capacity-fields", { signal }),
  });
}
