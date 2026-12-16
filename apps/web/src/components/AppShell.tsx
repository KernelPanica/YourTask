import { FirstVisitTour } from "../features/onboarding/FirstVisitTour";
import {
  BookOpen,
  CaretRight,
  Database,
  Columns,
  Kanban,
  Rows,
  Ruler,
  Shapes,
  DeviceMobile,
  List,
  ListBullets,
  SquaresFour,
  Trash,
  MagnifyingGlass,
  Stack,
  UsersFour,
  UsersThree,
  X,
  LockSimple,
  LinkSimple,
  Paperclip,
  ChatText,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { LensBanner } from "./LensControl";
import { AppBar } from "./AppBar";
import { AccountMenu } from "./AccountMenu";
import { UndoToast } from "../features/trash/Trash";
import { NotificationBell } from "../features/notifications/Bell";
import { CommandPalette } from "../features/search/CommandPalette";
import type { BoardSummary, Me } from "@yourtask/contracts";
import { useBoards, useLiveTickets } from "../api/boards";
import { useSpaces } from "../api/hooks";
import { usePinnedLinks } from "../api/pinned-links";
import { useI18n } from "../i18n";
import { BrandMark } from "./Brand";
import { SpaceWorkspaceNav, type SpaceTab } from "./SpaceWorkspaceNav";
import { groupBoards } from "../features/boards/board-groups";
import { canAdministerTask } from "../features/directory/shared";
const SIDEBAR_MIN = 72;
const SIDEBAR_MAX = 360;
const SIDEBAR_KEY = "yourtask.sidebar-width";
const boundWidth = (width: number) => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width));

export function AppShell({ me }: { me: Me }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_KEY);
      const width = stored === null ? 256 : Number(stored);
      return Number.isFinite(width) ? boundWidth(width) : 256;
    } catch {
      return 256;
    }
  });
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(sidebarWidth));
    } catch {
      /* Storage can be unavailable. */
    }
  }, [sidebarWidth]);
  const header = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const boards = useBoards();
  const spaces = useSpaces();
  const boardId = location.pathname.match(/^\/boards\/([^/]+)/)?.[1];
  const activeBoard = boards.data?.items.find((board) => board.id === boardId);
  const groupedBoards = groupBoards(boards.data?.items ?? [], locale);
  const spaceSlug = location.pathname.match(/^\/spaces\/([^/]+)/)?.[1];
  const activeSpaceId = activeBoard?.owner.kind === "space" ? activeBoard.owner.spaceId : undefined;
  const activeSpace = activeSpaceId
    ? spaces.data?.items.find((space) => space.id === activeSpaceId)
    : spaces.data?.items.find((space) => space.slug === (spaceSlug ? decodeURIComponent(spaceSlug) : ""));
  const requestedSpaceTab = new URLSearchParams(location.search).get("tab") as SpaceTab | null;
  const activeSpaceTab: SpaceTab = location.pathname.endsWith("/tree")
    ? "tree"
    : boardId && activeSpace
      ? "boards"
      : requestedSpaceTab && ["overview", "boards", "tickets", "milestones", "links", "settings"].includes(requestedSpaceTab)
        ? requestedSpaceTab
        : new URLSearchParams(location.search).has("q")
          ? "tickets"
          : "overview";
  const spacePins = usePinnedLinks("space", activeSpace?.id);
  const boardPins = usePinnedLinks("board", boardId);
  useLiveTickets();

  useEffect(() => {
    const element = header.current;
    const frame = element?.parentElement;
    if (!element || !frame) return;
    const measure = () => frame.style.setProperty("--app-header-height", `${element.getBoundingClientRect().height}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      frame.style.removeProperty("--app-header-height");
    };
  }, []);

  useEffect(() => setOpen(false), [location.key]);
  const dismissDrawer = useCallback(() => {
    setOpen(false);
    menuTrigger.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    drawerClose.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(".bell__panel, [aria-modal='true']")) return;
      dismissDrawer();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dismissDrawer, open]);

  const canAdminister = canAdministerTask(me);
  const organization = [
    { to: "/", label: t("shell.spaces"), icon: SquaresFour, end: true },
    { to: "/boards", label: t("shell.boards"), icon: Kanban, end: true },
    {
      to: "/people",
      label: t("shell.people"),
      icon: UsersThree,
      end: location.pathname === `/people/${me.user.id}`,
    },
    { to: "/teams", label: t("shell.teams"), icon: UsersFour, end: false },
    { to: "/guilds", label: t("shell.guilds"), icon: Stack, end: false },
    { to: "/dimensions", label: t("shell.dimensions"), icon: ListBullets, end: false },
    ...(!canAdminister && spaces.data?.items.some((space) => space.rights?.includes("tags"))
      ? [{ to: "/tags", label: t("ticket.tags"), icon: Shapes, end: false }]
      : []),
    { to: "/trash", label: t("shell.trash"), icon: Trash, end: false },
  ];
  const meLinks = [{ to: "/settings/sessions", label: t("shell.sessions"), icon: DeviceMobile, end: false }];
  const processEditor = { to: "/process-hints", label: t("shell.processHints"), icon: ChatText, end: false };
  const canConfigureProcess =
    !me.lens &&
    (canAdminister || spaces.data?.items.some((space) => space.rights?.includes("configure")));
  const setup =
    canAdminister
      ? [
          { to: "/types", label: t("shell.types"), icon: Shapes, end: false },
          { to: "/fields", label: t("shell.fields"), icon: Rows, end: false },
          ...(canConfigureProcess ? [processEditor] : []),
          { to: "/estimates", label: t("shell.estimates"), icon: Ruler, end: false },
          { to: "/link-types", label: t("shell.linkTypes"), icon: LinkSimple, end: false },
          { to: "/attachment-settings", label: t("shell.attachments"), icon: Paperclip, end: false },
          { to: "/tags", label: t("ticket.tags"), icon: Shapes, end: false },
          { to: "/access", label: t("shell.access"), icon: LockSimple, end: false },
        ]
      : canConfigureProcess
        ? [processEditor]
        : [];

  const renderLinks = (items: typeof organization) =>
    items.map(({ to, label, icon: Icon, end }) => (
      <NavLink
        className={({ isActive }) => `app-navigation__link ${isActive ? "is-active" : ""}`}
        aria-label={label}
        title={label}
        end={end}
        key={to}
        to={to}
      >
        <Icon aria-hidden="true" size={20} />
        <span>{label}</span>
      </NavLink>
    ));

  const renderBoard = (board: BoardSummary) => {
    const label = board.kind === "mine" ? t("boards.mine") : board.name;
    return (
      <NavLink
        aria-label={label}
        className={({ isActive }) =>
          `app-navigation__link app-navigation__link--board ${isActive ? "is-active" : ""}`
        }
        key={board.id}
        title={label}
        to={`/boards/${board.id}`}
      >
        <Columns aria-hidden="true" size={18} />
        <span>{label}</span>
      </NavLink>
    );
  };

  return (
    <div
      className={`app-shell with-appbar ${sidebarWidth < 160 ? "is-sidebar-compact" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <FirstVisitTour me={me} />
      <a className="skip-link" href="#main-content">
        {t("app.skipToContent")}
      </a>
      <AppBar
        end={
          <>
            <button
              aria-controls="app-sidebar"
              aria-expanded={open}
              aria-label={t(open ? "common.closeNavigation" : "common.openNavigation")}
              className="ui-icon-button app-topbar__menu"
              onClick={() => setOpen(!open)}
              ref={menuTrigger}
              type="button"
            >
              <List aria-hidden="true" size={24} />
            </button>
            <AccountMenu user={me.user} onOpen={() => setOpen(false)} />
          </>
        }
      />
      <aside className={`app-sidebar ${open ? "is-open" : ""}`} id="app-sidebar">
        <div className="app-sidebar__brand">
          <NavLink aria-label={t("app.name")} className="app-brand" to="/">
            <BrandMark />
            <span>{t("app.name")}</span>
          </NavLink>
          <button
            aria-label={t("common.closeNavigation")}
            className="ui-icon-button app-sidebar__close"
            onClick={dismissDrawer}
            ref={drawerClose}
            type="button"
          >
            <X aria-hidden="true" size={20} />
          </button>
        </div>
        <nav aria-label={t("shell.navigation")} className="app-navigation">
          <div className="palette-navigation">
            <NavLink
              aria-label={t("shell.search")}
              title={t("shell.search")}
              className={({ isActive }) => `app-navigation__link ${isActive ? "is-active" : ""}`}
              to="/search"
            >
              <MagnifyingGlass aria-hidden="true" size={20} />
              <span>{t("shell.search")}</span>
            </NavLink>
            <CommandPalette spaceId={activeSpace?.id} />
          </div>
          <div aria-label={t("shell.organization")} className="app-navigation__group" role="group">
            <span className="ui-eyebrow app-navigation__section">{t("shell.organization")}</span>
            {renderLinks(organization)}
          </div>
          <div aria-label={t("shell.myBoards")} className="app-navigation__group" role="group">
            <span className="ui-eyebrow app-navigation__section">{t("shell.myBoards")}</span>
            {groupedBoards.personal.map(renderBoard)}
            {groupedBoards.spaces.map((group) => (
              <details
                className="app-navigation__board-space"
                key={group.id}
                open={group.boards.some((board) => board.id === boardId) || undefined}
              >
                <summary aria-label={group.name} className="app-navigation__link" title={group.name}>
                  <Stack aria-hidden="true" size={18} />
                  <span>{group.name}</span>
                  <CaretRight aria-hidden="true" className="app-navigation__board-caret" size={14} />
                </summary>
                <div className="app-navigation__space-boards">{group.boards.map(renderBoard)}</div>
              </details>
            ))}
          </div>
          {activeSpace && spacePins.data?.items.length ? (
            <div
              aria-label={t("pinned.space") + ": " + activeSpace.name}
              className="app-navigation__group app-navigation__pinned"
              role="group"
            >
              <span className="ui-eyebrow app-navigation__section">{t("pinned.space")}</span>
              {spacePins.data.items.map((link) => (
                <a
                  className="app-navigation__link"
                  href={link.url}
                  key={link.id}
                  rel={/^https?:/i.test(link.url) ? "noreferrer" : undefined}
                  target={/^https?:/i.test(link.url) ? "_blank" : undefined}
                  title={link.title}
                >
                  <LinkSimple aria-hidden="true" size={18} />
                  <span>{link.title}</span>
                </a>
              ))}
            </div>
          ) : null}
          {activeBoard && boardPins.data?.items.length ? (
            <div aria-label={t("pinned.board")} className="app-navigation__group app-navigation__pinned" role="group">
              <span className="ui-eyebrow app-navigation__section">{t("pinned.board")}</span>
              {boardPins.data.items.map((link) => (
                <a
                  className="app-navigation__link"
                  href={link.url}
                  key={link.id}
                  rel={/^https?:/i.test(link.url) ? "noreferrer" : undefined}
                  target={/^https?:/i.test(link.url) ? "_blank" : undefined}
                  title={link.title}
                >
                  <LinkSimple aria-hidden="true" size={18} />
                  <span>{link.title}</span>
                </a>
              ))}
            </div>
          ) : null}
          <div aria-label={t("shell.me")} className="app-navigation__group" role="group">
            <span className="ui-eyebrow app-navigation__section">{t("shell.me")}</span>
            <NotificationBell sidebar />
            {renderLinks(meLinks)}
          </div>
          {canAdminister ? (
            <div aria-label={t("shell.administration")} className="app-navigation__group" role="group">
              <span className="ui-eyebrow app-navigation__section">{t("shell.administration")}</span>
              {renderLinks([{ to: "/settings/backup", label: t("backup.title"), icon: Database, end: false }])}
            </div>
          ) : null}
          {setup.length ? (
            <div aria-label={t("shell.setup")} className="app-navigation__group" role="group">
              <span className="ui-eyebrow app-navigation__section">{t("shell.setup")}</span>
              {renderLinks(setup)}
              {canAdminister ? (
                <a
                  aria-label={t("shell.apiDocs")}
                  title={t("shell.apiDocs")}
                  className="app-navigation__link"
                  href="/api/docs"
                  rel="noreferrer"
                  target="_blank"
                >
                  <BookOpen aria-hidden="true" size={20} />
                  <span>{t("shell.apiDocs")}</span>
                </a>
              ) : null}
            </div>
          ) : null}
        </nav>
        <div
          aria-label={t("shell.resizeSidebar")}
          aria-controls="app-sidebar"
          aria-orientation="vertical"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={sidebarWidth}
          className="app-sidebar__resize"
          role="separator"
          tabIndex={0}
          onKeyDown={(event) => {
            const next =
              event.key === "Home"
                ? SIDEBAR_MIN
                : event.key === "End"
                  ? SIDEBAR_MAX
                  : event.key === "ArrowLeft"
                    ? sidebarWidth - 16
                    : event.key === "ArrowRight"
                      ? sidebarWidth + 16
                      : null;
            if (next === null) return;
            event.preventDefault();
            setSidebarWidth(boundWidth(next));
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            drag.current = { x: event.clientX, width: sidebarWidth };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current) setSidebarWidth(boundWidth(drag.current.width + event.clientX - drag.current.x));
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        />
      </aside>
      {open ? (
        <button
          aria-label={t("common.closeNavigation")}
          className="app-navigation__backdrop"
          onClick={dismissDrawer}
          type="button"
        />
      ) : null}
      <div className="app-frame">
        <div className="app-header" data-yws-session-host="" ref={header}>
          <LensBanner me={me} />
        </div>
        {activeSpace ? <SpaceWorkspaceNav compact={Boolean(boardId)} activeTab={activeSpaceTab} space={activeSpace} /> : null}
        <main className="app-main" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
        <UndoToast />
      </div>
    </div>
  );
}
