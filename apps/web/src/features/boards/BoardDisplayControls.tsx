import { CARD_DENSITIES, DETAIL_LEVELS, type BoardCard, type BoardPrefs, type CardDensity } from "@yourtask/contracts";
import { Button } from "@yourworkspace/ui";
import { useI18n, type MessageKey } from "../../i18n";

interface Props {
  cards: readonly BoardCard[];
  prefs: BoardPrefs;
  levels: readonly number[];
  setPrefs(patch: Partial<BoardPrefs>): void;
}

/** Detail, density and visible levels are personal display choices. */
export function BoardDisplayControls({ cards, prefs, levels, setPrefs }: Props) {
  const { t } = useI18n();
  return (
    <div className="board-controls">
      {cards.some((card) => card.rework || card.reworkStoryIds?.length) ? (
        <button
          aria-pressed={Boolean(prefs.bugsSeparate)}
          className={`board-chip ${prefs.bugsSeparate ? "is-on" : ""}`}
          onClick={() => setPrefs({ bugsSeparate: !prefs.bugsSeparate })}
          type="button"
        >
          {t("board.rework.separate")}
        </button>
      ) : null}
      <div aria-label={t("board.detail")} className="board-segment" role="group">
        <span className="board-filter__label">{t("board.detail")}</span>
        {DETAIL_LEVELS.map((level) => (
          <button
            aria-pressed={prefs.detail === level}
            className={`board-segment__item ${prefs.detail === level ? "is-on" : ""}`}
            key={level}
            onClick={() => setPrefs({ detail: level, expanded: [] })}
            type="button"
          >
            {level}
          </button>
        ))}
      </div>
      {levels.length > 1
        ? levels.map((level) => {
            const hidden = prefs.hiddenLevels.includes(level);
            const lastVisible = !hidden && levels.filter((l) => !prefs.hiddenLevels.includes(l)).length === 1;
            return (
              <Button
                aria-pressed={hidden}
                disabled={lastVisible}
                key={level}
                onClick={() =>
                  setPrefs({
                    hiddenLevels: hidden
                      ? prefs.hiddenLevels.filter((item) => item !== level)
                      : [...prefs.hiddenLevels, level],
                  })
                }
                variant="ghost"
              >
                {t(hidden ? "board.showLevel" : "board.hideLevel", { level })}
              </Button>
            );
          })
        : null}
      <label className="board-filter__field board-filter__label" htmlFor="board-density">
        {t("board.density")}
        <select
          className="board-select"
          id="board-density"
          onChange={(event) => setPrefs({ density: event.target.value as CardDensity })}
          value={prefs.density}
        >
          {CARD_DENSITIES.map((density) => (
            <option key={density} value={density}>
              {t(`board.density.${density}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
