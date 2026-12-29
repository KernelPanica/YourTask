import { navigationBoards, selectedBoards, useNavigationPreferences } from "../features/navigation/preferences";
import { FirstVisitTour } from "../features/onboarding/FirstVisitTour";
import { StudioIcon } from "./StudioIcon";
import { ThemeToggle } from "./ThemeSwitcher";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { TrashSimple } from "@phosphor-icons/react";
import { Button } from "./ui";
import { AppBar, useSites } from "./AppBar";
import { AccountMenu } from "./AccountMenu";
import { UndoToast } from "../features/trash/Trash";
import { NotificationBell } from "../features/notifications/Bell";
import { CommandPalette } from "../features/search/CommandPalette";
import type { BoardSummary, Me } from "@yourtask/contracts";
import { useBoards, useLiveTickets } from "../api/boards";
import { useLogout, useMe, useSpaces } from "../api/hooks";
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
  if (me.hasWorkspaceAccess === false) return <NoWorkspace me={me} />;
  return <WorkspaceShell key={me.user.id} me={me} />;
}

function NoWorkspace({ me }: { me: Me }) {
  const { t, locale } = useI18n();
  const profile = useMe();
  const logout = useLogout();
  const sessions = useLocation().pathname === "/settings/sessions";
  const ru = locale === "ru";
  return (
    <div className="account-only">
      <AppBar
        end={
          <>
            <ThemeToggle />
            <Button variant="ghost" loading={logout.isPending} onClick={() => logout.mutate()}>
              {t("shell.signOut")}
            </Button>
          </>
        }
      />
      <main>
        {logout.isError && (
          <p role="alert">{ru ? "Не удалось выйти. Попробуйте ещё раз." : "Could not sign out. Try again."}</p>
        )}
        {sessions ? (
          <>
            <NavLink className="link-action" to="/">
              {t("common.back")}
            </NavLink>
            <Outlet />
          </>
        ) : (
          <section>
            <p>{me.user.name}</p>
            <h1>{ru ? "Нет доступных пространств" : "No workspaces available"}</h1>
            <p>
              {ru
                ? "Попросите руководителя проекта назначить вам роль. Когда доступ появится, проверьте его здесь."
                : "Ask your project manager to assign you a role, then check access here."}
            </p>
            <Button loading={profile.isFetching} onClick={() => void profile.refetch()}>
              {ru ? "Проверить доступ" : "Check access"}
            </Button>
            <NavLink className="link-action" to="/settings/sessions">
              {t("sessions.title")}
            </NavLink>
          </section>
        )}
      </main>
    </div>
  );
}

function WorkspaceShell({ me }: { me: Me }) {
  const [navigationPrefs, updateNavigation] = useNavigationPreferences(me.user.id);
  const sidebarKey = `${SIDEBAR_KEY}:${encodeURIComponent(me.user.id)}`;
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const stored = localStorage.getItem(sidebarKey) ?? localStorage.getItem(SIDEBAR_KEY);
      const width = stored === null ? 232 : Number(stored);
      return Number.isFinite(width) ? boundWidth(width) : 232;
    } catch {
      return 232;
    }
  });
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(sidebarKey, String(sidebarWidth));
    } catch {
      /* Storage can be unavailable. */
    }
  }, [sidebarWidth, sidebarKey]);
  const header = useRef<HTMLDivElement>(null);
  const location = useLocation();
  // Let an incoming Wiki action finish before claiming the user's first tour.
  const linkingFromWiki =
    location.pathname.replace(/\/$/, "") === "/link-document" ||
    (location.pathname.startsWith("/tickets/") && location.state?.fromWikiLink === true);
  const boards = useBoards();
  const spaces = useSpaces();
  const sites = useSites();
  const boardId = location.pathname.match(/^\/boards\/([^/]+)/)?.[1];
  const activeBoard = boards.data?.items.find((board) => board.id === boardId);
  const menuBoards = navigationBoards(
    (boards.data?.items ?? []).filter((board) => !navigationPrefs.hidden.includes(board.id)),
    navigationPrefs.order,
  );
  const groupedBoards = groupBoards(menuBoards, locale);
  const favoriteBoards = navigationBoards(selectedBoards(menuBoards, navigationPrefs.favorites), navigationPrefs.order);
  const recentBoards = selectedBoards(menuBoards, navigationPrefs.recent)
    .filter((board) => !navigationPrefs.favorites.includes(board.id))
    .slice(0, 5);
  useEffect(() => {
    if (activeBoard && activeBoard.kind !== "mine" && navigationPrefs.recent[0] !== activeBoard.id)
      updateNavigation({
        recent: [activeBoard.id, ...navigationPrefs.recent.filter((id) => id !== activeBoard.id)].slice(0, 12),
      });
  }, [activeBoard, navigationPrefs.recent, updateNavigation]);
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
      : requestedSpaceTab &&
          ["overview", "boards", "tickets", "milestones", "links", "settings"].includes(requestedSpaceTab)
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

  const compact = sidebarWidth < 160;
  const previousWidth = useRef(232);
  const sidebarLabel = compact
    ? locale === "ru"
      ? "Развернуть боковую панель"
      : "Expand sidebar"
    : locale === "ru"
      ? "Свернуть боковую панель"
      : "Collapse sidebar";
  const canAdminister = canAdministerTask(me);
  const accessLink = { to: "/access", label: t("shell.access"), icon: "ShieldCheck", end: false };
  const organization = [
    { to: "/spaces", label: t("shell.spaces"), icon: "SquaresFour", end: true },
    { to: "/boards", label: t("shell.boards"), icon: "Kanban", end: true },
    ...(sites.isPending || sites.data?.productWorkspace
      ? []
      : [{ to: "/products", label: locale === "ru" ? "Продукты" : "Products", icon: "Target", end: false }]),
    {
      to: "/people",
      label: t("shell.people"),
      icon: "UsersThree",
      end: location.pathname === `/people/${me.user.id}`,
    },
    ...(!canAdminister && spaces.data?.items.some((space) => space.canDelegate) ? [accessLink] : []),
    { to: "/teams", label: t("shell.teams"), icon: "Stack", end: false },
    { to: "/guilds", label: t("shell.guilds"), icon: "Folders", end: false },
    { to: "/dimensions", label: t("shell.dimensions"), icon: "ListBullets", end: false },
    ...(!canAdminister && spaces.data?.items.some((space) => space.rights?.includes("tags"))
      ? [{ to: "/tags", label: t("ticket.tags"), icon: "Types", end: false }]
      : []),
    { to: "/trash", label: t("shell.trash"), icon: "TrashSimple", end: false },
  ];
  const meLinks = [{ to: "/settings/sessions", label: t("shell.sessions"), icon: "Device", end: false }];
  const processEditor = { to: "/process-hints", label: t("shell.processHints"), icon: "ChatText", end: false };
  const canConfigureProcess = canAdminister || spaces.data?.items.some((space) => space.rights?.includes("configure"));
  const setup = canAdminister
    ? [
        {
          to: "/settings/planning",
          label: locale === "en" ? "Planning" : "Планирование",
          icon: "SlidersHorizontal",
          end: false,
        },
        { to: "/types", label: t("shell.types"), icon: "Types", end: false },
        { to: "/fields", label: t("shell.fields"), icon: "Rows", end: false },
        ...(canConfigureProcess ? [processEditor] : []),
        { to: "/estimates", label: t("shell.estimates"), icon: "SlidersHorizontal", end: false },
        { to: "/link-types", label: t("shell.linkTypes"), icon: "Link", end: false },
        ...(me.user.role === "superadmin" && me.session.mfa
          ? [{ to: "/attachment-settings", label: t("shell.attachments"), icon: "Files", end: false }]
          : []),
        { to: "/tags", label: t("ticket.tags"), icon: "Types", end: false },
        accessLink,
      ]
    : [
        ...(me.canEditTicketTypes ? [{ to: "/types", label: t("shell.types"), icon: "Types", end: false }] : []),
        ...(canConfigureProcess ? [processEditor] : []),
      ];

  const renderLinks = (items: typeof organization) =>
    items.map(({ to, label, icon, end }) => (
      <NavLink
        className={({ isActive }) => `app-navigation__link ${isActive ? "is-active" : ""}`}
        aria-label={label}
        title={label}
        end={end}
        key={to}
        to={to}
      >
        {icon === "TrashSimple" ? (
          <TrashSimple size={19} weight={location.pathname === to ? "fill" : "regular"} aria-hidden="true" />
        ) : (
          <StudioIcon name={icon} filled={location.pathname === to} size={19} />
        )}
        <span>{label}</span>
      </NavLink>
    ));

  const renderBoard = (board: BoardSummary) => {
    const label = board.kind === "mine" ? t("boards.mine") : board.name;
    return (
      <NavLink
        aria-label={label}
        className={({ isActive }) => `app-navigation__link app-navigation__link--board ${isActive ? "is-active" : ""}`}
        key={board.id}
        title={label}
        to={`/boards/${board.id}`}
      >
        <StudioIcon name={board.kind === "mine" ? "PersonTask" : "Kanban"} filled={boardId === board.id} size={18} />
        <span>{label}</span>
      </NavLink>
    );
  };

  return (
    <div
      className={`app-shell with-appbar ${sidebarWidth < 160 ? "is-sidebar-compact" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      {!linkingFromWiki && <FirstVisitTour me={me} />}
      <a className="skip-link" href="#main-content">
        {t("app.skipToContent")}
      </a>
      <AppBar
        start={
          <button
            aria-controls="app-sidebar"
            aria-expanded={open}
            aria-label={t(open ? "common.closeNavigation" : "common.openNavigation")}
            className="ui-icon-button app-topbar__menu"
            onClick={() => setOpen(!open)}
            ref={menuTrigger}
            type="button"
          >
            <StudioIcon name="List" size={21} />
          </button>
        }
        railAction={
          <button
            type="button"
            className="ui-icon-button appbar-rail-toggle"
            title={sidebarLabel}
            aria-label={sidebarLabel}
            aria-controls="app-sidebar"
            aria-expanded={!compact}
            onClick={() => {
              if (!compact) previousWidth.current = sidebarWidth;
              setSidebarWidth(compact ? previousWidth.current : SIDEBAR_MIN);
            }}
          >
            <StudioIcon name="SidebarSimple" size={18} />
          </button>
        }
        context={
          <div className="appbar-context">
            {location.pathname === "/" ? (
              <span>{locale === "ru" ? "Начать работу" : "Start working"}</span>
            ) : activeSpace ? (
              <>
                <NavLink to="/boards?mode=spaces">{t("shell.spaces")}</NavLink>
                <StudioIcon name="CaretRight" size={12} />
                <NavLink to={`/spaces/${encodeURIComponent(activeSpace.slug)}`}>{activeSpace.name}</NavLink>
              </>
            ) : activeBoard ? (
              <NavLink to="/boards">{t("shell.myBoards")}</NavLink>
            ) : (
              <span>
                {
                  [...organization, ...setup, ...meLinks].find(
                    ({ to }) => location.pathname === to || location.pathname.startsWith(to + "/"),
                  )?.label
                }
              </span>
            )}
          </div>
        }
        end={
          <>
            <CommandPalette spaceId={activeSpace?.id} />
            <ThemeToggle />
            <NotificationBell />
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
            <StudioIcon name="X" />
          </button>
        </div>
        <nav aria-label={t("shell.navigation")} className="app-navigation">
          <div aria-label={t("shell.myBoards")} className="app-navigation__group" role="group">
            {groupedBoards.personal.filter((b) => b.kind === "mine").map(renderBoard)}
            <NavLink className="app-navigation__link" to="/boards?mode=spaces">
              <StudioIcon name="SquaresFour" size={19} />
              <span>{locale === "ru" ? "Каталог досок" : "Board catalog"}</span>
            </NavLink>
            {favoriteBoards.length > 0 && (
              <div role="group" aria-label={locale === "ru" ? "Избранные доски" : "Favorite boards"}>
                <span className="app-navigation__recent-label">{locale === "ru" ? "Избранное" : "Favorites"}</span>
                {favoriteBoards.map(renderBoard)}
              </div>
            )}
            {recentBoards.length > 0 && (
              <div role="group" aria-label={locale === "ru" ? "Недавние доски" : "Recent boards"}>
                <span className="app-navigation__recent-label">{locale === "ru" ? "Недавние" : "Recent"}</span>
                {recentBoards.map(renderBoard)}
              </div>
            )}
            <div className="app-navigation__caption">
              <NavLink
                className="app-navigation__all-boards"
                aria-label={t("shell.boards")}
                to="/boards"
                title={t("shell.boards")}
              >
                <StudioIcon name="Kanban" size={18} />
                <span>{t("shell.myBoards")}</span>
                <StudioIcon name="CaretRight" size={14} />
              </NavLink>
            </div>
            {navigationBoards(
              groupedBoards.personal.filter((b) => b.kind !== "mine"),
              navigationPrefs.order,
            ).map(renderBoard)}
            {groupedBoards.spaces.map((group) => (
              <details
                className="app-navigation__board-space"
                key={group.id}
                open={navigationPrefs.spaces[group.id] ?? group.boards.some((board) => board.id === boardId)}
              >
                <summary
                  aria-label={group.name}
                  className="app-navigation__link"
                  title={group.name}
                  onClick={(event) => {
                    event.preventDefault();
                    updateNavigation({
                      spaces: {
                        ...navigationPrefs.spaces,
                        [group.id]: !(
                          navigationPrefs.spaces[group.id] ?? group.boards.some((board) => board.id === boardId)
                        ),
                      },
                    });
                  }}
                >
                  <StudioIcon name="Folder" size={19} />
                  <span>{group.name}</span>
                  <StudioIcon name="CaretRight" className="app-navigation__board-caret" size={14} />
                </summary>
                <div className="app-navigation__space-boards">
                  {navigationBoards(group.boards, navigationPrefs.order).map(renderBoard)}
                </div>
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
                  <StudioIcon name="Link" size={18} />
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
                  <StudioIcon name="Link" size={18} />
                  <span>{link.title}</span>
                </a>
              ))}
            </div>
          ) : null}
          <div aria-label={t("shell.organization")} className="app-navigation__group" role="group">
            <span className="app-navigation__section">{locale === "ru" ? "Команда" : "Team"}</span>
            {renderLinks(organization.filter((item) => item.to !== "/spaces" && item.to !== "/boards"))}
          </div>
          <div aria-label={t("shell.me")} className="app-navigation__group" role="group">
            <span className="ui-eyebrow app-navigation__section">{t("shell.me")}</span>
            {renderLinks([{ to: "/search", label: t("shell.search"), icon: "MagnifyingGlass", end: false }])}
            {renderLinks(meLinks)}
          </div>
          {me.user.role === "superadmin" && me.session.mfa ? (
            <div aria-label={t("shell.administration")} className="app-navigation__group" role="group">
              <span className="ui-eyebrow app-navigation__section">{t("shell.administration")}</span>
              {renderLinks([
                { to: "/settings/backup", label: t("backup.title"), icon: "Save", end: false },
                { to: "/settings/maintenance", label: t("maintenance.title"), icon: "SlidersHorizontal", end: false },
              ])}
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
                  <StudioIcon name="AddressBook" size={19} />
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
        <div className="app-header" data-yws-session-host="" ref={header}></div>
        {activeSpace && !boardId ? <SpaceWorkspaceNav activeTab={activeSpaceTab} space={activeSpace} /> : null}
        <main className="app-main" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
        <UndoToast />
      </div>
    </div>
  );
}
