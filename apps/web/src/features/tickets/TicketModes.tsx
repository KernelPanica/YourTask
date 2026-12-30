import { ArrowsOut, Rectangle, SidebarSimple } from "@phosphor-icons/react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMe } from "../../api/hooks";
import { rememberTicketMode, ticketMode, ticketReturnBoard, type TicketMode } from "../../app/TicketDrawer";
import { useI18n } from "../../i18n";

export function TicketModes({
  spaceSlug,
  expand,
}: {
  spaceSlug?: string | undefined;
  expand?: (() => void) | undefined;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const location = useLocation();
  const navigate = useNavigate();
  const user = useMe().data?.user.id;
  const current = ticketMode(location, user);
  const source = ticketReturnBoard(location);
  const change = (mode: TicketMode) => {
    if (user) rememberTicketMode(user, mode);
    if (mode === current) return;
    if (mode === "full" && expand) {
      expand();
      return;
    }
    void navigate(location.pathname + location.search + location.hash, {
      replace: true,
      state: {
        ...location.state,
        ticketMode: mode,
        ...(!source && {
          ticketList: {
            pathname: spaceSlug ? "/spaces/" + encodeURIComponent(spaceSlug) : "/search",
            search: spaceSlug ? "?tab=tickets" : "",
            hash: "",
            key: "origin",
            state: null,
          },
          directTicket: true,
        }),
      },
    });
  };
  return (
    <span className="ticket-modes" role="group" aria-label={ru ? "Открывать карточки" : "Ticket layout"}>
      {(
        [
          ["side", SidebarSimple, ru ? "Открыть сбоку" : "Open on the side"],
          ["center", Rectangle, ru ? "Открыть по центру" : "Open in the center"],
          ["full", ArrowsOut, ru ? "Открыть на всю страницу" : "Open full page"],
        ] as const
      ).map(([mode, Icon, label]) => (
        <button
          type="button"
          key={mode}
          aria-pressed={mode === current}
          title={label}
          aria-label={label}
          onClick={() => change(mode)}
        >
          <Icon aria-hidden="true" size={18} />
        </button>
      ))}
    </span>
  );
}
