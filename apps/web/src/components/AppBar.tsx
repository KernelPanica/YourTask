import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CURRENT_SITE, SITE_INFO, sortProducts, type SiteProduct } from "@yourtask/contracts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { BrandMark, YOURTASK_MARK } from "./Brand";
import { bindShellMenu, renderProductSwitcher } from "@yourworkspace/shell-ui";
import "@yourworkspace/shell-ui/styles.css";

const YOURWIKI_MARK = "/sites/yourwiki.svg?v=36687f7ac3";
const FALLBACK: SiteProduct[] = ["yourspace", CURRENT_SITE].map((id) => ({
  id,
  name: SITE_INFO[id]?.name ?? id,
  url: id === CURRENT_SITE ? "/" : "",
  logo: SITE_INFO[id]?.logo ?? "",
  description: SITE_INFO[id]?.description ?? { ru: "", en: "" },
}));

export function useSites() {
  return useQuery({
    queryKey: ["products"],
    queryFn: ({ signal }) =>
      api<{ products: SiteProduct[]; productWorkspace?: string }>("/api/v1/products", { signal }),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function AppBar({
  start,
  railAction,
  context,
  end,
}: {
  start?: ReactNode;
  railAction?: ReactNode;
  context?: ReactNode;
  end?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const sites = useSites();
  const host = useRef<HTMLDivElement>(null);
  const [markHosts, setMarkHosts] = useState<Element[]>([]);
  const markup = useMemo(() => {
    const list = sortProducts(
      sites.data?.products.length
        ? sites.data.products
        : FALLBACK.filter((item) => item.id === CURRENT_SITE || item.url),
    );
    const shown = list.some((item) => item.id === CURRENT_SITE) ? list : [...list, FALLBACK[1] as SiteProduct];
    return renderProductSwitcher({
      currentId: CURRENT_SITE,
      label: t("appbar.sites"),
      openLabel: t("appbar.open"),
      currentLabel: t("appbar.current"),
      triggerMarkHtml: "<span data-task-brand-slot></span>",
      products: shown.map((item) => ({
        id: item.id,
        name: item.name,
        ...(item.id === CURRENT_SITE ? { markHtml: "<span data-task-current-brand-slot></span>" } : {}),
        href: item.id === CURRENT_SITE ? "/" : item.url,
        logo: item.id === CURRENT_SITE ? YOURTASK_MARK : item.id === "yourwiki" ? YOURWIKI_MARK : item.logo,
        description: locale === "en" ? item.description.en : item.description.ru,
      })),
    });
  }, [sites.data, locale, t]);

  useEffect(() => {
    setMarkHosts(
      Array.from(host.current?.querySelectorAll("[data-task-brand-slot], [data-task-current-brand-slot]") ?? []),
    );
    const details = host.current?.querySelector<HTMLDetailsElement>("details");
    return details ? bindShellMenu(details) : undefined;
  }, [markup]);

  return (
    <nav aria-label={t("appbar.sites")} className="appbar">
      {start}
      <div className="appbar-brand">
        <div ref={host} dangerouslySetInnerHTML={{ __html: markup }} />
        {railAction}
      </div>
      {context}
      {markHosts.map((markHost, index) => createPortal(<BrandMark size={index ? 32 : 28} />, markHost, String(index)))}
      <div className="appbar-end" data-slot="appbar-end">
        {end}
      </div>
    </nav>
  );
}
