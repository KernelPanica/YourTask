import { ticketBackground, ticketMode, TicketDrawer } from "./TicketDrawer";
import { useSessionHeartbeat } from "./useSessionHeartbeat";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { firstVisitSignIn, firstVisitSsoEnabled } from "./firstVisitSso";
import { isTaskLoginScreen } from "@yourtask/contracts";
import { safeLoginReturn } from "@yourworkspace/client/return-path";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { useMe } from "../api/hooks";
import { TicketPrefix } from "../api/ticket-key";
import { useI18n } from "../i18n";
import { ErrorState, Loading } from "./states";
import { MaintenanceGate } from "../features/maintenance/MaintenanceGate";

const LoginPage = lazy(() => import("../features/auth/LoginPage").then((m) => ({ default: m.LoginPage })));
const AppShell = lazy(() => import("../components/AppShell").then((m) => ({ default: m.AppShell })));
const HomePage = lazy(() => import("../features/navigation/HomePage").then((m) => ({ default: m.HomePage })));
const SpacesPage = lazy(() => import("../features/spaces/SpacesPage").then((m) => ({ default: m.SpacesPage })));
const SpacePage = lazy(() => import("../features/spaces/SpacePage").then((m) => ({ default: m.SpacePage })));
const PeoplePage = lazy(() => import("../features/directory/PeoplePage").then((m) => ({ default: m.PeoplePage })));
const CatalogReportPage = lazy(() =>
  import("../features/directory/CatalogReportPage").then((m) => ({ default: m.CatalogReportPage })),
);
const PersonPage = lazy(() => import("../features/directory/PersonPage").then((m) => ({ default: m.PersonPage })));
const GroupsPage = lazy(() => import("../features/directory/GroupPages").then((m) => ({ default: m.GroupsPage })));
const GroupPage = lazy(() => import("../features/directory/GroupPages").then((m) => ({ default: m.GroupPage })));
const DimensionsPage = lazy(() =>
  import("../features/directory/DimensionPages").then((m) => ({ default: m.DimensionsPage })),
);
const DimensionPage = lazy(() =>
  import("../features/directory/DimensionPages").then((m) => ({ default: m.DimensionPage })),
);
const TypesPage = lazy(() => import("../features/setup/TypePages").then((m) => ({ default: m.TypesPage })));
const TypePage = lazy(() => import("../features/setup/TypePages").then((m) => ({ default: m.TypePage })));
const SchemePage = lazy(() => import("../features/setup/SchemePage").then((m) => ({ default: m.SchemePage })));
const WorkflowBindingsPage = lazy(() =>
  import("../features/setup/WorkflowBindingsPage").then((m) => ({ default: m.WorkflowBindingsPage })),
);
const LinkDocumentPage = lazy(() => import("../features/tickets/LinkDocumentPage"));
const TicketPage = lazy(() => import("../features/tickets/TicketPage").then((m) => ({ default: m.TicketPage })));
const TemplatePage = lazy(() => import("../features/setup/TemplatePage").then((m) => ({ default: m.TemplatePage })));
const FieldsPage = lazy(() => import("../features/setup/FieldPages").then((m) => ({ default: m.FieldsPage })));
const FieldPage = lazy(() => import("../features/setup/FieldPages").then((m) => ({ default: m.FieldPage })));
const EstimatesPage = lazy(() => import("../features/setup/EstimatesPage").then((m) => ({ default: m.EstimatesPage })));
const GuidePage = lazy(() => import("../features/help/GuidePage").then((m) => ({ default: m.GuidePage })));
const ProcessHintsPage = lazy(() =>
  import("../features/setup/ProcessHintsPage").then((m) => ({ default: m.ProcessHintsPage })),
);
const SearchPage = lazy(() => import("../features/search/SearchPage").then((m) => ({ default: m.SearchPage })));
const TrashPage = lazy(() => import("../features/trash/Trash").then((m) => ({ default: m.TrashPage })));
const AccessPage = lazy(() => import("../features/access/AccessPage").then((m) => ({ default: m.AccessPage })));
const ProfilePage = lazy(() => import("../features/access/AccessPage").then((m) => ({ default: m.ProfilePage })));
const TreePage = lazy(() => import("../features/tickets/TreePage").then((m) => ({ default: m.TreePage })));
const TagsPage = lazy(() => import("../features/tags/TagsPage").then((m) => ({ default: m.TagsPage })));
const LinkTypesPage = lazy(() => import("../features/setup/LinkTypesPage").then((m) => ({ default: m.LinkTypesPage })));
const PlanningSettingsPage = lazy(() =>
  import("../features/setup/PlanningSettingsPage").then((m) => ({ default: m.PlanningSettingsPage })),
);
const AttachmentSettingsPage = lazy(() =>
  import("../features/setup/AttachmentSettingsPage").then((m) => ({ default: m.AttachmentSettingsPage })),
);
const ProductPage = lazy(() => import("../features/progress/ProductRoute"));
const BoardsPage = lazy(() => import("../features/boards/BoardsPage").then((m) => ({ default: m.BoardsPage })));
const BoardPage = lazy(() => import("../features/boards/BoardPage").then((m) => ({ default: m.BoardPage })));
const NotificationSettingsPage = lazy(() =>
  import("../features/notifications/Bell").then((m) => ({ default: m.NotificationSettingsPage })),
);
const MaintenanceSettingsPage = lazy(() =>
  import("../features/backup/MaintenanceControls").then((m) => ({ default: m.MaintenanceSettingsPage })),
);
const BackupSettingsPage = lazy(() =>
  import("../features/backup/BackupSettingsPage").then((m) => ({ default: m.BackupSettingsPage })),
);
const SessionsPage = lazy(() => import("../features/sessions/SessionsPage").then((m) => ({ default: m.SessionsPage })));
const BotTicketSettingsPage = lazy(() =>
  import("../features/integrations/BotTicketPages").then((m) => ({ default: m.BotTicketSettingsPage })),
);
const BotTicketPlanPage = lazy(() =>
  import("../features/integrations/BotTicketPages").then((m) => ({ default: m.BotTicketPlanPage })),
);

/** Язык профиля — главный источник после входа. */
function useProfileAppearance() {
  const me = useMe();
  const { locale, setLocale } = useI18n();
  const profileLocale = me.data?.user.locale;
  useEffect(() => {
    if (profileLocale && profileLocale !== locale) setLocale(profileLocale);
  }, [profileLocale]);
  const animations = me.data?.user.animationsEnabled;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.animations = animations === false ? "off" : "on";
    return () => {
      delete root.dataset.animations;
    };
  }, [animations]);
}

function PublicOnly() {
  const me = useMe();
  const location = useLocation();
  const returnTo = safeLoginReturn(new URLSearchParams(location.search).get("returnTo"), isTaskLoginScreen);
  if (me.isPending) return <Loading />;
  if (me.data && new URLSearchParams(location.search).get("force") !== "1") {
    return <Navigate replace to={returnTo} />;
  }
  return <LoginPage />;
}

function Protected() {
  const me = useMe();
  const location = useLocation();
  const expired = useSessionHeartbeat(me.data?.session.id);
  if (expired) return null;
  if (me.isPending) return <Loading />;
  if (me.isError)
    return (
      <main className="route-error">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      </main>
    );
  if (!me.data) {
    const returnTo = safeLoginReturn(`${location.pathname}${location.search}${location.hash}`, isTaskLoginScreen);
    return <Navigate replace to={returnTo === "/" ? "/login" : `/login?returnTo=${encodeURIComponent(returnTo)}`} />;
  }
  return (
    <TicketPrefix.Provider value={me.data.ticketKeyPrefix}>
      <AppShell me={me.data} />
    </TicketPrefix.Provider>
  );
}

function ProductRoutes() {
  useProfileAppearance();
  const location = useLocation();
  const me = useMe();
  const [entryChecked, setEntryChecked] = useState(() => !firstVisitSsoEnabled());
  const checking = useRef(false);
  useEffect(() => {
    if (entryChecked || checking.current || !me.isSuccess) return;
    checking.current = true;
    const start = firstVisitSignIn(!!me.data, location);
    if (start) window.location.replace(start);
    else setEntryChecked(true);
  }, [entryChecked, me.isSuccess, me.data, location]);
  const background =
    me.data && me.data.hasWorkspaceAccess !== false && !me.isError
      ? ticketBackground(location, me.data.user.id)
      : undefined;
  const path = background?.pathname ?? location.pathname;
  const previous = useRef(path);
  const navigation = useNavigationType();
  // Only new full-page navigation starts at the top. Keep native Back, anchors and the board under a drawer.
  useLayoutEffect(() => {
    const restoringBoard = /^\/boards\/[^/]+$/.test(path) && location.state?.boardScroll;
    if (path !== previous.current && navigation !== "POP" && !location.hash && !restoringBoard) {
      document.documentElement.scrollTop = 0;
    }
    previous.current = path;
  }, [path, navigation, location.hash]);
  if (!entryChecked && !me.isError) return <Loading />;
  return (
    <Suspense fallback={<Loading />}>
      <Routes location={background ?? location}>
        <Route element={<PublicOnly />} path="/login" />
        <Route element={<Protected />}>
          <Route element={<HomePage />} path="/" />
          <Route element={<SpacesPage />} path="/spaces" />
          <Route element={<SpacePage />} path="/spaces/:slug" />
          <Route element={<TreePage />} path="/spaces/:slug/tree" />
          <Route element={<BoardsPage />} path="/boards" />
          <Route element={<ProductPage />} path="/products" />
          <Route element={<ProductPage />} path="/products/:id" />
          <Route element={<BoardPage />} path="/boards/:id" />
          <Route element={<TrashPage />} path="/trash" />
          <Route element={<SearchPage />} path="/search" />
          <Route element={<LinkDocumentPage />} path="/link-document" />
          <Route element={<GuidePage />} path="/help" />
          <Route element={<ProcessHintsPage />} path="/process-hints" />
          <Route element={<AccessPage />} path="/access" />
          <Route element={<ProfilePage />} path="/access/profiles/:id" />
          <Route element={<NotificationSettingsPage />} path="/settings/notifications" />
          <Route element={<SessionsPage />} path="/settings/sessions" />
          <Route element={<MaintenanceSettingsPage />} path="/settings/maintenance" />
          <Route element={<BackupSettingsPage />} path="/settings/backup" />
          <Route element={<BotTicketSettingsPage />} path="/integrations/ys-ai" />
          <Route element={<BotTicketPlanPage />} path="/integrations/ys-ai/ticket-plans/:id" />
          <Route element={<PeoplePage />} path="/people" />
          <Route element={<CatalogReportPage />} path="/people/catalog-report" />
          <Route element={<TypesPage />} path="/types" />
          <Route element={<TypePage />} path="/types/:id" />
          <Route element={<SchemePage />} path="/types/:id/scheme" />
          <Route element={<WorkflowBindingsPage />} path="/types/:id/workflow-bindings" />
          <Route element={<TicketPage />} path="/tickets/:key" />
          <Route element={<TemplatePage />} path="/templates/:id" />
          <Route element={<FieldsPage />} path="/fields" />
          <Route element={<FieldPage />} path="/fields/:id" />
          <Route element={<EstimatesPage />} path="/estimates" />
          <Route element={<LinkTypesPage />} path="/link-types" />
          <Route element={<TagsPage />} path="/tags" />
          <Route element={<PlanningSettingsPage />} path="/settings/planning" />
          <Route element={<AttachmentSettingsPage />} path="/attachment-settings" />
          <Route element={<PersonPage />} path="/people/:id" />
          <Route element={<GroupsPage kind="guilds" />} path="/guilds" />
          <Route element={<GroupPage kind="guilds" />} path="/guilds/:id" />
          <Route element={<GroupsPage kind="feature-teams" />} path="/teams" />
          <Route element={<GroupPage kind="feature-teams" />} path="/teams/:id" />
          <Route element={<DimensionsPage />} path="/dimensions" />
          <Route element={<DimensionPage />} path="/dimensions/:id" />
          <Route element={<Navigate replace to="/" />} path="*" />
        </Route>
      </Routes>
      {background && (
        <Routes>
          <Route
            path="/tickets/:key"
            element={
              <TicketDrawer centered={ticketMode(location, me.data?.user.id) === "center"}>
                {(props) => (
                  <Suspense fallback={<Loading />}>
                    <TicketPage {...props} />
                  </Suspense>
                )}
              </TicketDrawer>
            }
          />
        </Routes>
      )}
    </Suspense>
  );
}

export function AppRoutes() {
  return (
    <MaintenanceGate>
      <ProductRoutes />
    </MaintenanceGate>
  );
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
