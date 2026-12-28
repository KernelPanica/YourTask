import { Button } from "@yourworkspace/ui";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";
import { useEffect, useId, useRef } from "react";
import { useI18n } from "../../i18n";

import type { Choice, Chooser } from "./board-screen-types";

/** Выбор статуса на месте броска: не модальное окно, Esc и клик мимо закрывают, стрелки ходят по вариантам. */
export function StatusChooser({
  chooser,
  onChoose,
  onShift,
  onClose,
  outcomeLabel,
  waitingLabel,
  feedback,
}: {
  chooser: Chooser;
  onChoose(choice: Choice): void;
  onShift(direction: -1 | 1): void;
  onClose(): void;
  outcomeLabel(key: string): string;
  waitingLabel: string;
  feedback(choice: Choice): string;
}) {
  const { t } = useI18n();
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const node = ref.current;
    // Закрыли выбор — фокус возвращается туда, откуда его открыли (кнопка «Переместить»).
    const previous = document.activeElement;
    (
      node?.querySelector<HTMLButtonElement>("button[data-choice]:enabled") ??
      node?.querySelector<HTMLButtonElement>("button:enabled")
    )?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const all = [...(node?.querySelectorAll<HTMLButtonElement>("button[data-choice]:enabled") ?? [])];
        if (!all.length) return;
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
        all[next]?.focus();
        event.preventDefault();
      }
    };
    const onOutside = (event: MouseEvent) => {
      if (node && !node.contains(event.target as Node)) close.current();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onOutside);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onOutside);
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) previous.focus();
    };
  }, []);
  const left = Math.max(8, Math.min(chooser.x, window.innerWidth - 300));
  const top = Math.max(8, Math.min(chooser.y, window.innerHeight - 320));
  let group = "";
  return (
    <div aria-label={chooser.title} className="board-chooser" ref={ref} role="dialog" style={{ left, top }}>
      <p className="board-chooser__title">{chooser.title}</p>
      {chooser.adjacent && (
        <div className="board-chooser__reorder">
          <button data-choice type="button" disabled={!chooser.adjacent.previous} onClick={() => onShift(-1)}>
            <ArrowUp aria-hidden size={16} />
            {t("board.shiftUp")}
          </button>
          <button data-choice type="button" disabled={!chooser.adjacent.next} onClick={() => onShift(1)}>
            <ArrowDown aria-hidden size={16} />
            {t("board.shiftDown")}
          </button>
        </div>
      )}
      {chooser.choices.length === 0 && !chooser.adjacent ? <p className="board-hint">{t("board.nowhere")}</p> : null}
      <ul>
        {chooser.choices.map((choice) => {
          const reasonId = `${id}-${choice.status.id}-${choice.outcome ?? "none"}`;
          const heading = choice.column.status ? choice.column.zoneId : choice.column.id;
          const showHeading = chooser.choices.some((item) => item.column.id !== choice.column.id) && heading !== group;
          group = heading;
          return (
            <li key={`${choice.column.id}:${choice.status.id}:${choice.outcome ?? ""}`}>
              {showHeading ? <span className="board-chooser__group">{choice.column.name}</span> : null}
              <button
                aria-describedby={reasonId}
                data-choice
                className="board-chooser__item"
                disabled={chooser.card.unavailableStatusIds?.includes(choice.status.id)}
                onClick={() => onChoose(choice)}
                type="button"
              >
                <span>{choice.status.name}</span>
                {choice.outcome ? <span className="board-chooser__sub">{outcomeLabel(choice.outcome)}</span> : null}
                {choice.status.waiting ? <span className="board-chooser__sub">{waitingLabel}</span> : null}
              </button>
              <span id={reasonId} className="board-chooser__reason">
                {feedback(choice)}
              </span>
            </li>
          );
        })}
      </ul>
      <Button onClick={onClose} variant="ghost">
        {t("common.cancel")}
      </Button>
    </div>
  );
}
