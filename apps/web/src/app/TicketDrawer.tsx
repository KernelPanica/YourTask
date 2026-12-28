import { captureBoardPosition } from "../features/boards/board-return";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { matchPath, useLocation, useNavigate, type Location } from "react-router-dom";
import { useI18n } from "../i18n";
import { mountDialog } from "@yourworkspace/client/interactions";

/** The URL always identifies the ticket. Only an in-app board click has a board behind it. */
export function ticketBackground(current: Location): Location | undefined {
  if (!matchPath("/tickets/:key", current.pathname)) return undefined;
  const previous = current.state?.board as Location | undefined;
  if (typeof previous?.pathname !== "string" || !matchPath("/boards/:id", previous.pathname)) return undefined;
  return previous;
}

export function TicketDrawer({
  children,
}: {
  children: (props: { onDismiss(): void; onExpand(): void }) => ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const { locale } = useI18n();
  const dismiss = () => void navigate(-1);
  useEffect(() => {
    if (panel.current) return mountDialog(panel.current, { requestClose: dismiss });
  }, [navigate]);
  const expand = () => {
    const board = ticketBackground(location);
    const scroll = location.state?.boardScroll ?? captureBoardPosition();
    navigate(location.pathname + location.search + location.hash, {
      replace: true,
      state: { returnBoard: board, boardScroll: scroll, boardFocus: location.state?.boardFocus },
    });
  };
  return createPortal(
    <div
      className="task-ticket-shade"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        ref={panel}
        aria-label={locale === "ru" ? "Карточка" : "Ticket"}
        className="task-ticket-drawer"
      >
        {children({ onDismiss: dismiss, onExpand: expand })}
      </div>
    </div>,
    document.body,
  );
}

/** Only an internal board URL can be used as the full-page return destination. */
export function ticketReturnBoard(location: Location): Location | undefined {
  const board = location.state?.returnBoard as Location | undefined;
  if (
    !board ||
    typeof board.pathname !== "string" ||
    !matchPath("/boards/:id", board.pathname) ||
    !board.pathname.startsWith("/boards/")
  )
    return undefined;
  return board;
}
