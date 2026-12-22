import { Link } from "react-router-dom";
import type { BoardCard } from "@yourtask/contracts";
import { Button, Select } from "@yourworkspace/ui";
import { useFilters, useSearch } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import type { BoardPersonal } from "./board-personal";

export function BoardBacklog({
  personal,
  boardQuery,
  onChange,
  cards,
  spaceId,
  readOnly = false,
  onDrag,
  onDragEnd,
  onMove,
}: {
  personal: BoardPersonal;
  boardQuery?: string;
  onChange(patch: Partial<BoardPersonal>): void;
  cards: BoardCard[];
  spaceId?: string;
  readOnly?: boolean;
  onDrag(card: BoardCard): void;
  onDragEnd(): void;
  onMove(card: BoardCard, anchor: HTMLElement): void;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const errorText = useErrorText();
  const filters = useFilters(spaceId, personal.backlogOpen);
  const filter = filters.data?.items.find((item) => item.id === personal.backlogFilterId);
  // Resolve the saved ID against the current ACL-filtered list; never execute a stale saved query.
  const result = useSearch(personal.backlogOpen && filter ? filter.query : "", spaceId, 100);
  const current = new Map(cards.map((card) => [card.id, card]));
  return (
    <section className="board-backlog" aria-label={ru ? "Бэклог" : "Backlog"}>
      <Button
        variant="secondary"
        aria-expanded={personal.backlogOpen}
        aria-controls="board-backlog-content"
        onClick={() => onChange({ backlogOpen: !personal.backlogOpen })}
      >
        {personal.backlogOpen ? "▾" : "▸"} {ru ? "Бэклог" : "Backlog"}
      </Button>
      {personal.backlogOpen && (
        <div id="board-backlog-content" className="board-backlog__content">
          <Select
            label={ru ? "Сохранённый TQL бэклога" : "Saved backlog TQL"}
            value={filter?.id ?? ""}
            onChange={(event) => onChange({ backlogFilterId: event.target.value })}
          >
            <option value="">{ru ? "Выберите сохранённый фильтр" : "Choose a saved filter"}</option>
            {(filters.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
          <Link className="board-backlog__create" to="/search">
            {ru ? "Создать фильтр в поиске" : "Create a filter in search"}
          </Link>
          {filters.isError || result.isError ? (
            <p role="alert">
              {errorText(filters.error ?? result.error)}{" "}
              <button
                type="button"
                className="link-button"
                onClick={() => void (filters.isError ? filters.refetch() : result.refetch())}
              >
                {ru ? "Повторить" : "Retry"}
              </button>
            </p>
          ) : null}
          {filter && (
            <>
              <details className="board-backlog__filters">
                <summary>{ru ? "Какие карточки можно перенести?" : "Which issues can I move?"}</summary>
                <p className="ui-field__hint">{filter.query}</p>
                <p className="ui-field__hint">
                  {ru ? "Фильтр доски: " : "Board filter: "}
                  {boardQuery?.trim() || (ru ? "Все доступные карточки" : "All visible tickets")}
                </p>
                <p className="ui-field__hint">
                  {ru
                    ? "Перенос доступен для карточек доски с правом смены статуса."
                    : "Moves require a board issue and permission to change status."}
                </p>
              </details>
              {result.isFetching ? <p role="status">{ru ? "Загрузка…" : "Loading…"}</p> : null}
              {!result.isFetching && !result.isError && result.data && !result.isPlaceholderData && (
                <>
                  <p role="status">
                    {ru ? "Найдено" : "Found"}: {result.data.total}
                    {result.data.total > result.data.items.length
                      ? ` · ${ru ? "показано" : "shown"} ${result.data.items.length}`
                      : ""}
                  </p>

                  <ul className="board-backlog__items">
                    {result.data.items.map((item) => {
                      const card = current.get(item.id);
                      const movable = !readOnly && !item.titleOnly && card?.canMove;
                      return (
                        <li
                          key={item.id}
                          draggable={Boolean(movable)}
                          onDragStart={(event) => {
                            if (!movable || !card) {
                              event.preventDefault();
                              return;
                            }
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", card.key);
                            onDrag(card);
                          }}
                          onDragEnd={onDragEnd}
                        >
                          <Link to={`/tickets/${encodeURIComponent(item.key)}`}>
                            {item.key} · {item.title}
                          </Link>
                          {!movable ? (
                            <small className="board-backlog__reason">
                              {readOnly
                                ? ru
                                  ? "Режим просмотра: изменение статуса недоступно."
                                  : "Read-only view: status changes are unavailable."
                                : !card
                                  ? ru
                                    ? "Карточка вне загруженного вида доски. Для переноса откройте её и проверьте поля фильтра доски."
                                    : "Outside the loaded board view. Open this ticket and check the fields used by the board filter before moving it."
                                  : ru
                                    ? "Изменение статуса недоступно с вашими правами."
                                    : "Your permissions do not allow changing this status."}
                            </small>
                          ) : null}
                          {movable && card ? (
                            <Button variant="secondary" onClick={(event) => onMove(card, event.currentTarget)}>
                              {ru ? "Переместить" : "Move"}
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
