import { Breadcrumbs } from "@yourworkspace/ui";
import { StudioIcon } from "./StudioIcon";
import { useEffect, useRef, useState, useId } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { Space } from "@yourtask/contracts";
import { Badge } from "./ui";
import { useI18n } from "../i18n";

export type SpaceTab = "overview" | "boards" | "tickets" | "tree" | "milestones" | "links" | "settings";

const TABS = [
  { id: "overview", key: "spaceNav.overview", icon: "SquaresFour" },
  { id: "boards", key: "spaceNav.boards", icon: "Kanban" },
  { id: "tickets", key: "spaceNav.tickets", icon: "ListBullets" },
  { id: "tree", key: "spaceNav.tree", icon: "TreeStructure" },
  { id: "milestones", key: "spaceNav.milestones", icon: "PushPin" },
  { id: "links", key: "spaceNav.links", icon: "Link" },
  { id: "settings", key: "spaceNav.settings", icon: "GearSix" },
] as const;

export function SpaceWorkspaceNav({
  space,
  activeTab,
  compact = false,
}: {
  space: Space;
  activeTab: SpaceTab;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const [expanded, setExpanded] = useState(false);
  const tabsId = useId();
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const navigation = tabs.current;
    const active = navigation?.querySelector('[aria-current="page"]');
    if (!navigation || !active) return;
    const revealActiveTab = () => {
      const bounds = navigation.getBoundingClientRect();
      const target = active.getBoundingClientRect();
      if (target.left < bounds.left) navigation.scrollLeft += target.left - bounds.left;
      if (target.right > bounds.right) navigation.scrollLeft += target.right - bounds.right;
    };
    revealActiveTab();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealActiveTab);
    observer.observe(navigation);
    observer.observe(active);
    return () => observer.disconnect();
  }, [activeTab, space.id]);
  const base = `/spaces/${encodeURIComponent(space.slug)}`;
  const href = (tab: SpaceTab) => {
    const destination = tab === "overview" ? base : tab === "tree" ? `${base}/tree` : `${base}?tab=${tab}`;
    const q = params.get("q");
    return q && (tab === "tree" || tab === "tickets")
      ? `${destination}${destination.includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}`
      : destination;
  };

  return (
    <section
      aria-label={t("spaceNav.label")}
      className={compact ? "space-workspace space-workspace--board" : "space-workspace"}
    >
      {compact && (
        <button
          type="button"
          className="space-workspace__toggle"
          aria-expanded={expanded}
          aria-controls={tabsId}
          onClick={() => setExpanded(!expanded)}
        >
          <span>{space.name}</span> <StudioIcon name="CaretDown" size={14} />
        </button>
      )}
      <div className="space-workspace__heading">
        <Breadcrumbs
          className="space-workspace__crumbs"
          label={t("spaces.title")}
          trailingSeparator
          items={[{ id: "spaces", label: t("spaces.title"), href: "/boards?mode=spaces" }]}
          renderLink={(item) => <Link to={item.href}>{item.label}</Link>}
        />
        <div className="space-workspace__title">
          <h1>{space.name}</h1>
          {space.role === "owner" ? <Badge>{t(`spaces.role.${space.role}`)}</Badge> : null}
        </div>
      </div>
      <nav id={tabsId} aria-label={t("spaceNav.label")} className="space-workspace__tabs" ref={tabs}>
        {TABS.map(({ id, key, icon }) => (
          <Link
            aria-current={activeTab === id ? "page" : undefined}
            className={`space-workspace__tab ${activeTab === id ? "is-active" : ""}`}
            key={id}
            to={href(id)}
          >
            <StudioIcon name={icon} filled={activeTab === id} size={18} />
            <span>{t(key)}</span>
          </Link>
        ))}
      </nav>
    </section>
  );
}
