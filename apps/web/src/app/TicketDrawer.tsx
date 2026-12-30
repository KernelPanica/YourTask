import { captureBoardPosition } from "../features/boards/board-return";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { matchPath, useLocation, useNavigate, type Location } from "react-router-dom";
import { useI18n } from "../i18n";
import { mountDialog } from "@yourworkspace/client/interactions";

export type TicketMode = "side" | "center" | "full";

export function rememberTicketMode(userId: string, mode: TicketMode) {
  try {
    localStorage.setItem("yourtask:ticket-mode:" + userId, mode);
  } catch {
    // The active history entry still carries the requested layout.
  }
}

function preferredMode(userId?: string) {
  try {
    return userId && localStorage.getItem("yourtask:ticket-mode:" + userId);
  } catch {
    return null;
  }
}

/** Only an internal board, search or space list can stay mounted under a ticket. */
function ticketSource(current: Location): Location | undefined {
  if (!matchPath("/tickets/:key", current.pathname)) return undefined;
  const { board, returnBoard, ticketList } = current.state ?? {};
  const from = (board ?? returnBoard ?? ticketList) as Location | undefined;
  if (
    !from ||
    typeof from.pathname !== "string" ||
    !/^\/(?!\/)/.test(from.pathname) ||
    /[?#\\]/.test(from.pathname) ||
    (from.search && (typeof from.search !== "string" || !from.search.startsWith("?"))) ||
    (from.hash && (typeof from.hash !== "string" || !from.hash.startsWith("#")))
  )
    return undefined;
  if (board || returnBoard) return matchPath("/boards/:id", from.pathname) ? from : undefined;
  return from.pathname === "/search" ||
    matchPath("/spaces/:slug", from.pathname) ||
    matchPath("/spaces/:slug/tree", from.pathname)
    ? from
    : undefined;
}

export function ticketMode(current: Location, userId?: string): TicketMode {
  if (!ticketSource(current)) return "full";
  const { ticketMode, returnBoard, board } = current.state;
  const mode = ticketMode ?? (returnBoard ? "full" : preferredMode(userId));
  return mode === "side" || mode === "center" || mode === "full" ? mode : board ? "side" : "full";
}

export function ticketBackground(current: Location, userId?: string): Location | undefined {
  return ticketMode(current, userId) === "full" ? undefined : ticketSource(current);
}

export function TicketDrawer({
  children,
  centered = false,
}: {
  centered?: boolean;
  children: (props: { onDismiss(): void; onExpand(): void }) => ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const { locale } = useI18n();
  const dismiss = () => {
    const source = ticketSource(location);
    if (source && location.state?.directTicket) {
      void navigate(source.pathname + source.search + source.hash, { replace: true });
    } else void navigate(-1);
  };
  useEffect(() => {
    if (panel.current) return mountDialog(panel.current, { requestClose: dismiss });
  }, [navigate]);
  const expand = () => {
    const board = location.state?.board ?? location.state?.returnBoard;
    const scroll = location.state?.boardScroll ?? captureBoardPosition();
    navigate(location.pathname + location.search + location.hash, {
      replace: true,
      state: { ...location.state, board: undefined, returnBoard: board, boardScroll: scroll, ticketMode: "full" },
    });
  };
  return createPortal(
    <div
      className="task-ticket-shade"
      data-centered={centered}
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

/** Used by the full-page Back link as well as drawer expansion. */
export function ticketReturnBoard(location: Location): Location | undefined {
  return ticketSource(location);
}
