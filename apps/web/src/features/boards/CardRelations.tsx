import { RelationList } from "../tickets/RelationList";
import { useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { BoardCard } from "@yourtask/contracts";
import { StudioIcon } from "../../components/StudioIcon";
import { useI18n } from "../../i18n";
import { ticketLinkLabel } from "../tickets/link-label";

type Kind = "parents" | "children" | "links";
type Item = { key: string; title: string; label?: string };
type Group = { kind: Kind; icon: string; singular: string; plural: string; items: Item[] };

/** No extra card requests. Project only the relationships the viewer can follow. */
export function CardRelations({ card, hierarchy, links }: { card: BoardCard; hierarchy: boolean; links: boolean }) {
  const { locale, t } = useI18n();
  const location = useLocation();
  const listId = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState<Kind | null>(null);
  const ru = locale === "ru";
  const groups: Group[] = [];
  if (hierarchy) {
    const parents = card.parents.flatMap((p) => (p.key && !p.titleOnly ? [{ key: p.key, title: p.title ?? "" }] : []));
    const children = card.children ?? card.sharedWork?.parts ?? [];
    if (parents.length)
      groups.push({
        kind: "parents",
        icon: "ArrowUp",
        singular: ru ? "Родитель" : "Parent",
        plural: ru ? "Родители" : "Parents",
        items: parents,
      });
    if (children.length)
      groups.push({
        kind: "children",
        icon: "TreeStructure",
        singular: ru ? "Дочерняя задача" : "Child",
        plural: ru ? "Дочерние задачи" : "Children",
        items: children,
      });
  }
  if (links && card.links?.length) {
    const items = card.links.map(({ key, title, typeKey, direction, label }) => ({
      key,
      title,
      label: ticketLinkLabel(t, typeKey, direction, label),
    }));
    groups.push({
      kind: "links",
      icon: "Link",
      singular: ru ? "Связь" : "Link",
      plural: ru ? "Связи" : "Links",
      items,
    });
  }
  if (!groups.length) return null;
  const active = groups.find(({ kind, items }) => kind === open && (kind === "links" || items.length > 1));
  const destination = (key: string) => ({ to: `/tickets/${key}`, state: { board: location }, draggable: false });
  return (
    <div
      className="board-relations"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !active) return;
        event.stopPropagation();
        setOpen(null);
        trigger.current?.focus();
      }}
    >
      {groups.map(({ kind, icon, items, singular, plural }) => {
        const first = items[0];
        if (kind !== "links" && first && items.length === 1)
          return (
            <Link
              className="board-relation"
              key={kind}
              {...destination(first.key)}
              title={`${singular}: ${first.key} · ${first.title}`}
              aria-label={`${singular}: ${first.key}`}
            >
              <StudioIcon name={icon} size={15} />
              {first.key}
            </Link>
          );
        const label = `${plural}: ${items.length}`;
        return (
          <button
            type="button"
            className="board-relation"
            key={kind}
            aria-label={label}
            aria-expanded={active?.kind === kind}
            aria-controls={active?.kind === kind ? listId : undefined}
            title={
              kind === "links"
                ? items
                    .slice(0, 4)
                    .map((item) => `${item.label} · ${item.key}`)
                    .join("\n")
                : label
            }
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setOpen(active?.kind === kind ? null : kind);
            }}
          >
            <StudioIcon name={icon} size={16} />
            {items.length}
          </button>
        );
      })}
      {active && (
        <div id={listId} className="board-relation-list">
          <RelationList
            key={active.kind}
            items={active.items}
            label={active.plural}
            searchText={(item) => [item.key, item.title, item.label].join(" ")}
            render={({ key, title, label }, index) => (
              <li key={`${key}:${index}`}>
                <Link {...destination(key)}>
                  {label && <span>{label}</span>} <strong>{key}</strong> {title}
                </Link>
              </li>
            )}
          />
        </div>
      )}
    </div>
  );
}
