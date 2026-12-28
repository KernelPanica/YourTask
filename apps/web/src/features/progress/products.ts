import type { ProductOverview, ProductSummary } from "@yourtask/contracts";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useI18n } from "../../i18n";

export const base = "/api/v1/tracked-products";
export const productUrl = (id: string) => base + "/" + encodeURIComponent(id);
export function useCopy() {
  const { locale } = useI18n();
  return (ru: string, en: string) => (locale === "ru" ? ru : en);
}
export function useCatalogue() {
  return useQuery({
    queryKey: ["tracked-products"],
    queryFn: ({ signal }) => api<{ items: ProductSummary[]; creatableSpaceIds: string[] }>(base, { signal }),
    retry: false,
  });
}
export function useProduct(id: string, filter: URLSearchParams) {
  const params = new URLSearchParams();
  for (const key of ["stage", "source", "entry"]) {
    const value = filter.get(key);
    if (value) params.set(key, value);
  }
  return useInfiniteQuery({
    queryKey: ["tracked-products", id, params.toString()],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) => {
      const current = new URLSearchParams(params);
      if (pageParam) current.set("before", pageParam);
      return api<ProductOverview>(productUrl(id) + "?" + current.toString(), { signal });
    },
    getNextPageParam: (page) => page.nextCursor || undefined,
    refetchInterval: 30_000,
    retry: false,
  });
}
export function useRefreshProducts() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["tracked-products"] });
}
export function saveProductChange<T>(url: string, body: object, patch = false) {
  return api<T>(url, { method: patch ? "PATCH" : "POST", body: JSON.stringify(body) });
}
export const measured = (value: string, unit: string) => value + (unit === "%" ? "" : " ") + unit;
