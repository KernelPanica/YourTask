import { DotsSixVertical } from "@phosphor-icons/react";
import { useState } from "react";
import { TextField } from "@yourworkspace/ui";

interface Props {
  legend: string;
  russian: boolean;
  disabled: boolean;
  statuses: string[];
  options: string[];
  catalogReady: boolean;
  onChange: (next: string[]) => void;
}

export function ZoneStatuses({ legend, russian, disabled, statuses, options, catalogReady, onChange }: Props) {
  const [query, setQuery] = useState("");
  const [drag, setDrag] = useState<{ source: string; target: string } | null>(null);
  const term = query.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(term);
  const selected = statuses.filter(matches);
  const available = options.filter((name) => !statuses.includes(name) && matches(name));
  const sortable = statuses.length > 1 && !term;

  function move(source: string, to: number) {
    const from = statuses.indexOf(source);
    if (disabled || from < 0 || from === to || to < 0 || to >= statuses.length) return;
    const next = [...statuses];
    next.splice(from, 1);
    next.splice(to, 0, source);
    onChange(next);
  }

  return (
    <fieldset className="board-settings__statuses">
      <legend>{legend}</legend>
      <TextField
        label={russian ? "Поиск статуса" : "Search statuses"}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {sortable && (
        <small>
          {russian
            ? "Порядок колонок слева направо. Перетащите за ручку или используйте стрелки."
            : "Columns run left to right. Drag a handle or use the arrows."}
        </small>
      )}
      <ol className="board-status-order">
        {selected.map((name, index) => (
          <li
            key={name}
            data-placement={
              drag?.target === name && drag.source !== name
                ? statuses.indexOf(drag.source) < index
                  ? "after"
                  : "before"
                : undefined
            }
            onDragOver={(event) => {
              if (!drag || disabled || !sortable) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (drag.target !== name) setDrag({ ...drag, target: name });
            }}
            onDrop={(event) => {
              if (!drag || !sortable) return;
              event.preventDefault();
              move(drag.source, index);
              setDrag(null);
            }}
          >
            {sortable && (
              <button
                type="button"
                className="board-zone-order__grip"
                disabled={disabled}
                draggable={!disabled}
                tabIndex={-1}
                aria-label={russian ? `Перетащить статус: ${name}` : `Drag status: ${name}`}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", name);
                  setDrag({ source: name, target: name });
                }}
                onDragEnd={() => setDrag(null)}
              >
                <DotsSixVertical size={20} aria-hidden="true" />
              </button>
            )}
            <label>
              <input
                type="checkbox"
                checked
                disabled={disabled}
                onChange={() => onChange(statuses.filter((item) => item !== name))}
              />
              <span>
                {name}
                {catalogReady && !options.includes(name) && (russian ? " (вне схемы)" : " (outside scheme)")}
              </span>
            </label>
            {sortable && (
              <div className="board-zone-order__buttons">
                {([-1, 1] as const).map((delta) => (
                  <button
                    type="button"
                    key={delta}
                    aria-label={`${russian ? (delta < 0 ? "Статус выше" : "Статус ниже") : delta < 0 ? "Move status up" : "Move status down"}: ${name}`}
                    disabled={disabled || index + delta < 0 || index + delta >= statuses.length}
                    onClick={() => move(name, index + delta)}
                  >
                    {delta < 0 ? "↑" : "↓"}
                  </button>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="board-status-options">
        {available.map((name) => (
          <label key={name}>
            <input type="checkbox" checked={false} disabled={disabled} onChange={() => onChange([...statuses, name])} />
            {name}
          </label>
        ))}
      </div>
      {!available.length && !selected.length && term && (
        <small>{russian ? "Статусы не найдены" : "No matching statuses"}</small>
      )}
    </fieldset>
  );
}
