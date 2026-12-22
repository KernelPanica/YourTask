import type { BoardPrefs } from "@yourtask/contracts";
import { CHIP_NONE } from "@yourtask/contracts";
import { useMemo } from "react";
import { type LoadedBoard } from "../../api/boards";
import { useTicketTypes } from "../../api/hooks";
import { useI18n, type MessageKey } from "../../i18n";
import { valuesOf } from "./lanes";

interface Props {
  data: LoadedBoard;
  prefs: BoardPrefs;
  setPrefs(patch: Partial<BoardPrefs>): void;
}

/** Dimension values and saved TQL filters share the board's personal chip preferences. */
export function BoardFilterChips({ data, prefs, setPrefs }: Props) {
  const { t } = useI18n();
  const types = useTicketTypes();
  const { board, cards } = data;
  const typeOf = (id: string) => types.data?.items.find((item) => item.id === id);
  const fieldName = (key: string) => data.dimensions.find((item) => item.key === key)?.name ?? key;
  const dimLabel = (dim: string) =>
    dim.startsWith("field:") ? `${fieldName(dim.slice(6))}:` : t(`board.chips.${dim}` as MessageKey);

  /**
   * Чипы — быстрые фильтры над доской (R-2.18): команды, стримы, типы, исполнители, теги, любое измерение и «Без …».
   * Выключенный скрывает карточки, доска и счётчики не меняются. Состояние — личное и в адресе.
   */
  const chipGroups = useMemo(() => {
    const groups: { dim: string; label: string; values: { id: string; name: string }[] }[] = [];
    for (const dim of board.chips) {
      const values = new Map<string, string>();
      let empty = false;
      for (const card of cards) {
        const list =
          dim === "type" ? [{ id: card.typeId, title: typeOf(card.typeId)?.name ?? card.typeId }] : valuesOf(card, dim);
        if (!list.length) empty = true;
        list.forEach((value) => values.set(value.id, value.title));
      }
      const sorted = [...values].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
      if (empty && dim !== "type") sorted.push({ id: CHIP_NONE, name: t("board.chips.none") });
      groups.push({ dim, label: dimLabel(dim), values: sorted });
    }
    return groups;
  }, [board.chips, cards, types.data, data.dimensions, t]);
  const off = new Set(prefs.chipsOff);
  const tqlOn = prefs.tqlOn.filter((id) => board.tqlChips.some((chip) => chip.id === id));
  return (
    <>
      {chipGroups.some((group) => group.values.length) || board.tqlChips.length ? (
        <div className="board-filter">
          {chipGroups.map((group) =>
            group.values.length ? (
              <div aria-label={group.label} className="board-chips" key={group.dim} role="group">
                <span className="board-filter__label">{group.label}</span>
                {group.values.map((value) => {
                  const id = `${group.dim}:${value.id}`;
                  const on = !off.has(id);
                  return (
                    <button
                      aria-pressed={on}
                      className={`board-chip ${on ? "is-on" : ""}`}
                      key={id}
                      onClick={() =>
                        setPrefs({
                          chipsOff: on ? [...prefs.chipsOff, id] : prefs.chipsOff.filter((item) => item !== id),
                        })
                      }
                      type="button"
                    >
                      {value.name}
                    </button>
                  );
                })}
              </div>
            ) : null,
          )}
          {board.tqlChips.length ? (
            <div aria-label={t("board.chips.more")} className="board-chips" role="group">
              <span className="board-filter__label">{t("board.chips.more")}</span>
              {board.tqlChips.map((chip) => {
                const on = tqlOn.includes(chip.id);
                return (
                  <button
                    aria-pressed={on}
                    className={`board-chip board-chip--filter ${on ? "is-on" : ""}`}
                    key={chip.id}
                    onClick={() =>
                      setPrefs({
                        tqlOn: on ? prefs.tqlOn.filter((id) => id !== chip.id) : [...prefs.tqlOn, chip.id],
                      })
                    }
                    title={chip.query}
                    type="button"
                  >
                    {chip.name}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
