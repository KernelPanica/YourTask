import { useId, useState, type ReactNode } from "react";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";

/** Keep large related lists reachable without making the ticket page unbounded. */
export function RelationList<T>({
  items,
  label,
  searchText,
  render,
  listClassName = "relation-list",
}: {
  items: readonly T[];
  label: string;
  searchText(item: T): string;
  render(item: T, index: number): ReactNode;
  listClassName?: string;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru",
    id = useId();
  const [expanded, setExpanded] = useState(false),
    [query, setQuery] = useState("");
  const large = items.length > 5;
  const selected =
    expanded && query.trim()
      ? items.filter((item) =>
          searchText(item).toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale)),
        )
      : expanded
        ? items
        : items.slice(0, 5);
  return (
    <div className="form-stack">
      {large && (
        <div className="button-row">
          <Button
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => {
              setExpanded(!expanded);
              setQuery("");
            }}
          >
            {expanded
              ? ru
                ? "Свернуть до 5"
                : "Show first 5"
              : ru
                ? `Показать все (${items.length})`
                : `Show all (${items.length})`}
          </Button>
        </div>
      )}
      {large && expanded && (
        <Input
          label={`${ru ? "Поиск" : "Search"}: ${label}`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <ul className={listClassName} id={id} aria-label={label}>
        {selected.map(render)}
      </ul>
      {expanded && query.trim() && !selected.length && <p role="status">{ru ? "Совпадений нет" : "No matches"}</p>}
    </div>
  );
}
