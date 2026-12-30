import { QuickEditTicket } from "../tickets/TicketCellEditor";
import { ShareTicket } from "../tickets/ShareTicket";
import { RelationList } from "../tickets/RelationList";
import { captureBoardPosition, preserveBoardLinkFocus } from "./board-return";
import type { MouseEvent } from "react";
import { ArrowsDownUp, LockSimple, Warning } from "@phosphor-icons/react";
import { type BoardCard, type BoardReworkBug, type CardDensity, type PersonLoad } from "@yourtask/contracts";
import { avatarInitials } from "@yourworkspace/core";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { StudioIcon } from "../../components/StudioIcon";
import { Badge } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { TypeMark } from "../setup/shared";
import { CardRelations } from "./CardRelations";
import type { Placement } from "./cardOrder";
import { cardAccent, type BoardPersonal } from "./board-personal";

// Share formatters across the board. Calendar days never change with the browser's timezone.
function dayFormats(locale: string) {
  return {
    short: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }),
    full: new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }),
  };
}
const boardDates = { ru: dayFormats("ru-RU"), en: dayFormats("en-GB") };
function calendarDay(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function CardView({
  card,
  personal,
  selected,
  onSelect,
  density,
  repeat,
  showStatus,
  typeName,
  typeMark,
  dragging,
  placement,
  locale,
  onDragStart,
  onDragEnd,
  onMove,
  outcomeLabel,
  overload,
  reworkBugs,
}: {
  card: BoardCard;
  personal: BoardPersonal;
  selected: boolean;
  onSelect: (() => void) | undefined;
  density: CardDensity;
  repeat: boolean;
  showStatus: boolean;
  typeName: string;
  typeMark: Omit<Parameters<typeof TypeMark>[0], "size"> | undefined;
  dragging: boolean;
  placement: Placement | undefined;
  locale: string;
  onDragStart(): void;
  onDragEnd(): void;
  onMove(anchor: HTMLElement): void;
  outcomeLabel(key: string): string;
  overload: PersonLoad[];
  reworkBugs: BoardReworkBug[];
}) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const openTicket = (part: "title" | "key") => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const state = { ...location.state, boardScroll: captureBoardPosition(), boardFocus: { key: card.key, part } };
    // Replace the board entry as well, so browser Back and the explicit return
    // link restore the same view after the drawer has been expanded or reloaded.
    navigate(location.pathname + location.search + location.hash, { replace: true, state });
    navigate(`/tickets/${card.key}`, { state: { board: { ...location, state }, ...state } });
  };
  const day = locale === "en" ? boardDates.en : boardDates.ru;
  const start = calendarDay(card.startDate);
  const end = calendarDay(card.endDate);
  const deadline = calendarDay(card.due);
  const date = deadline ?? end ?? start;
  const dates = date
    ? [
        start && `${t("ticket.startDate")} ${day.full.format(new Date(start))}`,
        end && `${t("ticket.endDate")} ${day.full.format(new Date(end))}`,
        deadline && deadline !== end && `${t("board.deadline")} ${day.full.format(new Date(deadline))}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  const show = (field: NonNullable<BoardPersonal["cardFields"]>[number]) =>
    personal.cardFields === null || personal.cardFields.includes(field);
  const customFields = personal.cardFields !== null;
  const accentValue =
    personal.cardColor === "type"
      ? card.typeId
      : personal.cardColor === "status"
        ? card.statusName
        : personal.cardColor === "priority"
          ? card.priority
          : card.team?.id;
  const accent =
    personal.cardColor === "type"
      ? (typeMark?.color ?? cardAccent("type", accentValue))
      : cardAccent(personal.cardColor, accentValue);
  const people = card.assignees.map((person) => person.name).join(", ");
  return (
    <article
      ref={preserveBoardLinkFocus}
      aria-label={`${card.key} ${card.title}`}
      style={accent ? { borderInlineStart: `4px solid ${accent}` } : undefined}
      className={`board-card ${customFields ? "board-card--custom-fields" : ""} board-card--${density} ${repeat ? "board-card--repeat" : ""} ${dragging ? "is-dragging" : ""} ${placement ? "board-card--drop-" + placement : ""} ${card.overdue ? "board-card--overdue" : ""}`}
      data-board-key={card.key}
      draggable={card.canMove}
      onDragEnd={onDragEnd}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.key);
        onDragStart();
      }}
    >
      <Link
        className="board-card__title"
        draggable={false}
        title={card.title}
        state={{ board: location }}
        data-board-ticket-link="title"
        onClick={openTicket("title")}
        to={`/tickets/${card.key}`}
      >
        {card.title}
      </Link>
      {overload.map(({ person, load, norm }) => (
        <span className="board-wip__chip" key={person.id}>
          {t("board.wip.personOver", { name: person.name, load, norm })}
        </span>
      ))}
      {repeat ? <p className="board-card__repeat">{t("board.sameTicket")}</p> : null}
      {card.sharedWork ? (
        <div className="board-shared-summary">
          {card.coordinator ? <span>{t("board.shared.coordinator", { name: card.coordinator.name })}</span> : null}
          <div className="board-shared-summary__teams">
            {card.involvedTeams?.map((team) => (
              <span className="board-tag" key={team.id}>
                {team.name}
              </span>
            ))}
          </div>
          {card.sharedWork.total ? (
            <>
              <span>{t("board.shared.parts", { done: card.sharedWork.done, total: card.sharedWork.total })}</span>
              <progress
                max={card.sharedWork.total}
                value={card.sharedWork.done}
                aria-label={t("board.shared.parts", { done: card.sharedWork.done, total: card.sharedWork.total })}
              />
              <RelationList
                items={card.sharedWork.parts}
                label={t("sharedWork.parts")}
                listClassName="board-shared-summary__parts"
                searchText={(part) => [part.key, part.title, part.team?.name, part.statusName].join(" ")}
                render={(part) => (
                  <li key={part.id}>
                    <Link
                      to={`/tickets/${part.key}`}
                      state={{ board: location }}
                      draggable={false}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <strong>{part.team?.name ?? part.key}</strong>
                      {part.team ? <span>{part.key}</span> : null}
                    </Link>
                    <small>{part.statusName}</small>
                  </li>
                )}
              />
            </>
          ) : null}
        </div>
      ) : null}
      {card.rework ? (
        <div className="board-rework-summary">
          {card.rework.awaiting ? <span>{t("board.rework.awaiting", { count: card.rework.awaiting })}</span> : null}
          {card.rework.active ? <strong>{t("board.rework.active", { count: card.rework.active })}</strong> : null}
          {card.rework.known ? <span>{t("board.rework.known", { count: card.rework.known })}</span> : null}
        </div>
      ) : null}
      <div className="board-card__tags">
        {show("type") && (!typeMark || customFields || density === "detailed") && (
          <span className="board-tag">{typeName}</span>
        )}
        {show("streams") &&
          card.streams.map((stream) => (
            <span className="board-tag board-tag--stream" key={stream.id}>
              {stream.name}
            </span>
          ))}
        {show("team") && (customFields || density === "detailed") && card.team ? (
          <span className="board-tag">{card.team.name}</span>
        ) : null}
        {show("tags") && (customFields || density === "detailed")
          ? card.tags.map((tag) => (
              <span className="board-tag board-tag--muted" key={tag}>
                {tag}
              </span>
            ))
          : null}
      </div>
      <div className="board-card__meta">
        <CardRelations card={card} hierarchy={show("parents")} links={show("links")} />
        {!customFields &&
          density === "compact" &&
          show("streams") &&
          card.streams.map((stream) => <span key={stream.id}>{stream.name}</span>)}
        {show("status") && (
          <span
            className={
              customFields || showStatus || density === "detailed" || card.outcome ? "board-card__status" : "vh"
            }
          >
            {card.statusName}
            {card.outcome ? ` · ${outcomeLabel(card.outcome)}` : ""}
          </span>
        )}
        {show("assignees") &&
          (customFields || density === "detailed") &&
          (people ? <span>{people}</span> : <span className="board-card__muted">{t("board.noAssignee")}</span>)}
        {show("due") && date ? (
          <time className="board-card__due" dateTime={date} title={dates} aria-label={dates}>
            <StudioIcon name="CalendarBlank" size={14} />
            {!deadline && !end && t("ticket.startDate") + " "}
            {day.short.format(new Date(date))}
          </time>
        ) : null}
        {show("progress") && !customFields && density === "normal" && card.progress && card.progress.total > 0 && (
          <span
            className="board-card__due"
            title={t("board.progress", { done: card.progress.done, total: card.progress.total })}
          >
            <StudioIcon name="ListChecks" size={15} />
            {card.progress.done} / {card.progress.total}
          </span>
        )}
        {card.overdue ? (
          <Badge variant="danger">
            <Warning aria-hidden="true" size={14} />
            {t("board.overdue")}
          </Badge>
        ) : null}
        {card.aged ? (
          <Badge variant="warning">
            <StudioIcon name="Clock" size={14} />
            {t("board.aged")}
          </Badge>
        ) : null}
        {card.blocked ? <Badge variant="warning">{t("board.blockedFlag")}</Badge> : null}
        {show("priority") && (customFields || (density === "detailed" && card.priority !== "normal")) ? (
          <span>{t(`ticket.priority.${card.priority}` as MessageKey)}</span>
        ) : null}
      </div>
      {show("progress") && (customFields || density === "detailed") && card.progress && card.progress.total > 0 ? (
        <div
          aria-label={t("board.progress", { done: card.progress.done, total: card.progress.total })}
          className="board-card__progress"
          role="img"
        >
          <span style={{ width: `${Math.round((card.progress.done / card.progress.total) * 100)}%` }} />
        </div>
      ) : null}
      {reworkBugs.length ? (
        <ul className="board-rework-bugs" aria-label={t("board.rework.active", { count: reworkBugs.length })}>
          {reworkBugs.map((bug) => (
            <li key={bug.id}>
              <Link to={`/tickets/${bug.key}`} draggable={false} onClick={(event) => event.stopPropagation()}>
                <span>{bug.key}</span> {bug.title}
              </Link>
              <small>
                {bug.statusName}
                {bug.inReview
                  ? ` · ${t(bug.fixState === "waiting_review" ? "board.rework.waitingReview" : "board.rework.waitingFix")}`
                  : ""}
                {bug.rounds ? ` · ${t("board.rework.round", { count: bug.rounds })}` : ""}
              </small>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="board-card__footer">
        {placement === "swap" && (
          <span className="board-card__swap">
            <ArrowsDownUp aria-hidden size={16} weight="bold" />
            {t("board.swap")}
          </span>
        )}
        {onSelect ? (
          <input
            aria-label={t("bulk.select", { key: card.key })}
            checked={selected}
            onChange={onSelect}
            type="checkbox"
          />
        ) : null}
        {show("type") && typeMark && (
          <span className="board-card__type" title={typeName}>
            <TypeMark color={typeMark.color} icon={typeMark.icon} iconColor={typeMark.iconColor ?? null} size={13} />
            <span className="vh">{typeName}</span>
          </span>
        )}
        <Link
          className="board-card__key"
          state={{ board: location }}
          data-board-ticket-link="key"
          onClick={openTicket("key")}
          to={`/tickets/${card.key}`}
        >
          {card.key}
        </Link>
        <ShareTicket ticketKey={card.key} />
        <QuickEditTicket ticketKey={card.key} permissions={card.permissions} />
        {show("numbers") && (customFields || density === "detailed") && card.numbers.length ? (
          <span className="board-card__number" title={t("flow.hint")}>
            {t("flow.number", { number: card.numbers.join(" · ") })}
          </span>
        ) : null}
        {card.canMove ? (
          <button
            aria-label={t("board.moveCard", { key: card.key })}
            className="board-card__move"
            onClick={(event) => onMove(event.currentTarget)}
            type="button"
          >
            <StudioIcon name="Forward" size={16} />
          </button>
        ) : (
          <LockSimple aria-label={t("board.cannotMove")} className="board-card__lock" size={14} />
        )}
        {show("assignees") && card.assignees.length > 0 && !customFields && density !== "detailed" ? (
          <span className="board-card__avatars" title={people}>
            <span className="vh">{people}</span>
            {card.assignees.slice(0, 2).map((person) => (
              <span
                aria-hidden="true"
                className={`board-avatar board-avatar--${(person.name.codePointAt(0) ?? 0) % 5}`}
                key={person.id}
              >
                {avatarInitials(person.name, "words-codepoints", "")}
              </span>
            ))}
            {card.assignees.length > 2 && <span aria-hidden="true">+{card.assignees.length - 2}</span>}
          </span>
        ) : null}
      </div>
    </article>
  );
}
