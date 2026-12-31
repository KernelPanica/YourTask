import { registerSpaceLifecycle } from "./spaces/lifecycle-routes.js";
import { registerConsolidation } from "./consolidation/routes.js";
import { onboardingRoutes } from "./onboarding.js";
import { apiKeyRoutes } from "./api-keys/routes.js";
import { apiKeyPagePaths } from "@yourworkspace/service/api-key-management";
import { hasSessionActivity } from "@yourworkspace/client/session-heartbeat";
import { sourceLinkRoutes } from "./tickets/source-links.js";
import { installMaintenanceGate, scheduleMaintenance, maintenanceRoutes, maintenanceService } from "./maintenance.js";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { loadConfig, spaceManagesSessions, type AppConfig } from "./config.js";
import { migrate, openDatabase, orm as createOrm, type Database } from "./db/index.js";
import { resolveTicketPrefix } from "./tickets/key-prefix.js";
import { problemResponses, registerErrorHandling, sendProblem } from "./errors.js";
import { DevYourSpace, devYourSpaceRoutes } from "./auth/dev-yourspace.js";
import { OidcYourSpace } from "./auth/oidc-provider.js";
import { IdentityProviderError, type IdentityProvider } from "./auth/provider.js";
import { IdentityChecks, IdentityStatusUnavailable } from "@yourworkspace/service/identity-freshness";
import { SqlSessionOutages } from "@yourworkspace/service/session-outage";
import { authRoutes } from "./auth/routes.js";
import { accessRoutes } from "./access/routes.js";
import { accessService } from "./access/service.js";
import {
  DEV_YOURWIKI_PATH,
  DevYourWiki,
  devYourWikiRoutes,
  YourWikiApi,
  type YourWiki,
} from "./integrations/yourwiki.js";
import { linkRoutes } from "./tickets/links.js";
import { planningRoutes } from "./integrations/planning-settings.js";
import { yourDashRoutes } from "./integrations/yourdash-routes.js";
import { yourSpaceProfileOrgRoutes } from "./integrations/yourspace-profile-org.js";
import {
  BOT_TICKET_BROWSER_PLANS,
  BOT_TICKET_CONTEXT,
  BOT_TICKET_CREDENTIALS,
  BOT_TICKET_OPERATIONS,
  BOT_TICKET_PLANS,
  botTicketEditRoutes,
} from "./integrations/bot-ticket-edits.js";
import {
  BOT_NOTIFICATION_CREDENTIALS,
  BOT_NOTIFICATION_FEED,
  botNotificationRoutes,
} from "./integrations/bot-notifications.js";
import { attachmentRoutes, attachmentService, registerFileTransfers } from "./attachments/routes.js";
import { createTrash, trashRoutes } from "./tickets/trash.js";
import { sharedWorkRoutes } from "./tickets/shared-work.js";
import { tagRoutes } from "./tags/routes.js";
import { tqlRoutes } from "./tickets/tql.js";
import { notificationRoutes } from "./notifications/routes.js";
import { createEmailWorker, type EmailTransport } from "./notifications/email.js";
import { createSendmailTransport } from "./notifications/email-transport.js";
import { notifier, TestChannel, type NotifyEvent } from "./notifications/service.js";
import { sprintRoutes } from "./sprints.js";
import { progressRoutes, progressReceiver, registerProductManagement } from "./progress/routes.js";
import { automationRoutes } from "./automations/routes.js";
import { boardRoutes } from "./boards/routes.js";
import { wipRoutes } from "./wip/routes.js";
import { boardTemplateRoutes } from "./boards/templates.js";
import { processHintRoutes } from "./process-hints.js";
import { milestoneRoutes } from "./milestones.js";
import { pinnedLinkRoutes } from "./pinned-links.js";
import { spaceTemplateRoutes } from "./spaces/templates.js";
import { ticketsChanged } from "./events.js";
import { productRoutes } from "./products.js";
import { historyService } from "./tickets/history.js";
import { numberingService } from "./tickets/numbering.js";
import { treeStore } from "./tickets/tree.js";
import { createSessionRepository, sessionType } from "./auth/installed-sessions.js";
import { clearSessionCookie, readCookie, sessionCookieName, SessionStore, type Auth } from "./auth/sessions.js";
import { spaceRoutes } from "./spaces/routes.js";
import { dataVolumes, monitorRoutes, monitorWebhook } from "./ops/monitor.js";
import { spaceExportRoutes } from "./ops/space-export.js";
import { dimensionRoutes } from "./directory/dimensions.js";
import { FEATURE_TEAMS, groupRoutes, GUILDS } from "./directory/groups.js";
import { peopleRoutes } from "./directory/people.js";
import { DisabledCatalog, YourSpaceCatalog, type Catalog } from "./catalog/catalog.js";
import { DevCatalog } from "./catalog/dev-catalog.js";
import { catalogRoutes } from "./catalog/routes.js";
import { CatalogSync } from "./catalog/sync.js";
import { fieldRoutes } from "./ticket-types/fields.js";
import { scaleRoutes } from "./ticket-types/scales.js";
import { typeRoutes } from "./ticket-types/types.js";
import { schemeRoutes } from "./ticket-types/schemes.js";
import { upgradeWorkflowBindings } from "./tickets/workflow-bindings-upgrade.js";
import { workflowBindingsRoutes } from "./tickets/workflow-bindings-routes.js";
import { ticketRoutes } from "./tickets/routes.js";
import { reworkRoutes } from "./tickets/rework.js";
import { historyRoutes } from "./tickets/comments.js";
import { backupService } from "./backup/service.js";
import { backupRoutes } from "./backup/routes.js";
import { seedTestData } from "./testing/seed.js";
import { importLegacySpacePolicies } from "./access/upgrade.js";

export const VERSION = "0.1.0";

export interface CreateAppOptions {
  config?: AppConfig;
  /** Explicit test-only migration probe. Never selected by deployment environment. */
  databaseProbe?: { database: Database; migrate: (db: Database) => Promise<void> | void };
  /** Каталог собранного веб-интерфейса; по умолчанию apps/web/dist. */
  webRoot?: string;
  /** Подмена провайдера YourSpace (для тестов OIDC). */
  provider?: IdentityProvider;
  /** Подмена каталога YourSpace (для тестов). */
  catalog?: Catalog;
  /** Подмена запроса списка сайтов к YourSpace (для тестов переключателя). */
  productsFetch?: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  /** Подмена доставки почты в тестах. Требует настроенного отправителя. */
  notificationEmailTransport?: EmailTransport;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Пакет уведомлений текущего запроса. */
    notifyBuffer?: NotifyEvent[];
  }
  interface FastifyInstance {
    /** Синхронизация с каталогом YourSpace (docs/adr/0009). */
    catalogSync: CatalogSync;
    /** База приложения — для автотестов и служебных задач (пересчёт свёрток). */
    db: Database;
    /** Тестовый адаптер очереди уведомлений (вне production). */
    notificationsTest: TestChannel | null;
  }
}

const APP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

export async function createApp(options: CreateAppOptions = {}): Promise<FastifyInstance> {
  const config = { ...(options.config ?? loadConfig()) };
  if (config.sessionType !== sessionType) throw new Error("Session provider differs from the installed build");
  const app = Fastify({
    // Field values are a JSON Schema union. Keep strict validation and preserve their original scalar type.
    ajv: { customOptions: { allowUnionTypes: true } },
    trustProxy: config.trustProxy,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    logger: {
      level: config.logLevel,
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        'req.headers["x-yourtask-csrf"]',
        'res.headers["set-cookie"]',
      ],
      serializers: {
        // Без query string: в ней бывают одноразовые коды входа.
        req: (request) => ({
          method: request.method,
          url: request.url.split("?")[0] ?? request.url,
          remoteAddress: request.ip,
        }),
      },
    },
  });

  if (options.databaseProbe && config.profile !== "test")
    throw new Error("Database probe is available only in the test profile");
  const db = options.databaseProbe?.database ?? openDatabase(config.databasePath, config.databaseUrl);
  try {
    if (options.databaseProbe) await options.databaseProbe.migrate(db);
    else await migrate(db);
    if (config.continueTicketSeries) config.ticketKeyPrefix = await resolveTicketPrefix(db);
    if (config.seedTestData && !(await (await maintenanceService(db)).state()).enabled) await seedTestData(db);
    await upgradeWorkflowBindings(db);
    await importLegacySpacePolicies(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  const beforeClose: (() => Promise<void>)[] = [];
  app.addHook("onClose", async () => {
    for (const task of beforeClose) await task();
    await db.close();
  });
  const orm = createOrm(db);
  if (!(await (await maintenanceService(db)).state()).enabled) {
    // Номера в потоке: первое заполнение после миграции (YT-11, docs/adr/0017).
    await numberingService(db, treeStore(db), historyService(db)).ensure();
  }

  registerErrorHandling(app);
  let resolveMaintenanceAuth: (request: FastifyRequest) => Promise<Auth | null> = async () => null;
  const installMaintenanceRelease = await installMaintenanceGate(app, db, (request) => resolveMaintenanceAuth(request));
  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header(
      "Referrer-Policy",
      (apiKeyPagePaths as readonly string[]).includes(request.url.split("?")[0] ?? "") ? "same-origin" : "no-referrer",
    );
    reply.header("X-Frame-Options", "DENY");
    if (request.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (
      !request.url.startsWith("/dev/") &&
      !request.url.startsWith("/api/") &&
      String(reply.getHeader("Content-Type") ?? "").startsWith("text/html") &&
      !reply.getHeader("Content-Security-Policy")
    ) {
      reply.header("Content-Security-Policy", APP_CONTENT_SECURITY_POLICY);
    }
  });

  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: "YourTask API",
        version: VERSION,
        description:
          "Every YourTask client (web, assistant, mobile) works through this API. " +
          "Errors use RFC 9457 Problem Details with a machine-readable `code`. " +
          "Mutations require the `x-yourtask-csrf` header from `GET /api/v1/me`.",
      },
      tags: [
        { name: "auth", description: "Sign-in with a YourSpace account" },
        { name: "me", description: "Profile and sessions" },
        { name: "spaces", description: "Spaces" },
        { name: "people", description: "People directory" },
        { name: "guilds", description: "Guilds (with a lead)" },
        { name: "feature-teams", description: "Feature teams (with a PM)" },
        { name: "dimensions", description: "Dimensions for filters and boards" },
        { name: "history", description: "Append-only change log and status sequence for metrics" },
        { name: "comments", description: "Comments with mentions; making a task from a comment" },
        { name: "tickets", description: "Tickets: key, fields, description, checklist, people, status, archive" },
        { name: "ticket-types", description: "Ticket types, status schemes, templates and subordination rules" },
        { name: "fields", description: "Ticket fields" },
        { name: "estimates", description: "Estimate scales, converter and rollup in a chosen scale" },
        { name: "catalog", description: "YourSpace people catalog: matching report and export for profiles" },
        { name: "integrations", description: "Server-to-server routes with delegated user access" },
        { name: "admin", description: "Administration" },
        { name: "system", description: "Service endpoints" },
      ],
      components: {
        securitySchemes: {
          session: { type: "apiKey", in: "cookie", name: sessionCookieName(config.secureCookies) },
          catalogExport: {
            type: "http",
            scheme: "bearer",
            description: "YOURTASK_CATALOG_EXPORT_TOKEN, for YourSpace reading guilds and teams",
          },
          yourDashDelegation: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "Ed25519 JWT",
            description: "Short-lived YourDash assertion for the real viewer, scoped to people:read",
          },
          yourSpaceProfileDelegation: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "Ed25519 JWT",
            description: "Short-lived YourSpace assertion bound to the real viewer and target profile",
          },
          productApiKey: { type: "http", scheme: "bearer", description: "Local tickets:read API key issued at /API" },
          botNotificationCredential: {
            type: "http",
            scheme: "bearer",
            description: "Personal YourTask credential bound to a YourSpace account, scoped to notifications:read",
          },
          botTicketPreview: {
            type: "http",
            scheme: "bearer",
            description: "Personal Bot Telegram ticket preview credential",
          },
          botTicketExecution: {
            type: "http",
            scheme: "bearer",
            description: "Single-plan execution grant activated by browser confirmation",
          },
        },
      },
      security: [{ session: [] }],
    },
    refResolver: { buildLocalReference: (json, _baseUri, _fragment, index) => (json.$id as string) ?? `def-${index}` },
  });
  await app.register(fastifySwaggerUi, { routePrefix: "/api/docs", staticCSP: true });
  app.get("/api/openapi.json", { schema: { hide: true } }, async () => app.swagger());

  const sessionRepository = createSessionRepository(orm, config);
  try {
    await sessionRepository.ready();
  } catch (error) {
    await sessionRepository.close();
    await db.close();
    throw error;
  }
  if (sessionRepository)
    beforeClose.push(async () => {
      await sessionRepository.close();
    });
  const sessions = new SessionStore(
    orm,
    config.secretKey,
    config.sessionTtlHours,
    config.sessionIdleMinutes,
    sessionRepository,
    spaceManagesSessions(config),
  );
  let provider = options.provider;
  let devCatalog: DevCatalog | undefined;
  if (!provider) {
    if (config.yourspace.mode === "dev") {
      devCatalog = await DevCatalog.create(db);
      provider = new DevYourSpace(devCatalog);
    } else {
      provider = new OidcYourSpace(config.yourspace, fetch, config.authProvider === "external");
    }
  }
  const liveProvider = provider instanceof OidcYourSpace && config.yourspace.mode === "oidc" ? provider : null;
  const ownerIdentity = new IdentityChecks<boolean>(5_000);
  const sessionChecks = new IdentityChecks<boolean>();
  const sessionOutages = liveProvider ? new SqlSessionOutages(db) : undefined;
  const identitySubject = async (userId: string) => {
    if (config.yourspace.mode !== "oidc") return;
    return (
      (await db
        .prepare("SELECT subject FROM identity_bindings WHERE user_id=? AND issuer=?")
        .get(userId, config.yourspace.issuer)) as { subject: string } | undefined
    )?.subject;
  };
  const ownerStatus = liveProvider
    ? async (userId: string) => {
        const subject = await identitySubject(userId);
        if (!subject) return false;
        return ownerIdentity.check(subject, async () => {
          if (config.authProvider === "yourspace") {
            const status = await liveProvider.directoryStatus(subject);
            return status.active && status.role === "superadmin";
          }
          const status = await liveProvider.externalStatus(subject);
          if (status) return status.active && status.admin;
          for (const token of (await sessions.identityTokens(userId)).slice(0, 3)) {
            try {
              const admin = await liveProvider.userinfoAdmin(token, subject);
              if (admin !== undefined) return admin;
            } catch (error) {
              if (!(error instanceof IdentityProviderError) || !error.rejected) throw error;
            }
          }
          throw new IdentityStatusUnavailable();
        });
      }
    : undefined;
  const sourceIdentity = new IdentityChecks<boolean>(5_000);
  const checkProgressOwner = liveProvider
    ? async (id: string, elevated: boolean) => {
        if (elevated) return ownerStatus ? ownerStatus(id) : false;
        const subject = await identitySubject(id);
        if (!subject) return false;
        return sourceIdentity.check(subject, async () => {
          if (config.authProvider === "yourspace") return (await liveProvider.directoryStatus(subject)).active;
          const status = await liveProvider.externalStatus(subject);
          if (!status) throw new IdentityStatusUnavailable();
          return status.active;
        });
      }
    : undefined;
  app.decorateRequest("auth", null);
  const configuredSessionCookie = sessionCookieName(config.secureCookies);
  resolveMaintenanceAuth = async (request) =>
    await sessions.resolve(readCookie(request, configuredSessionCookie), false);
  app.addHook("onRequest", async (request, reply) => {
    if (
      !request.url.startsWith("/api/") &&
      !(apiKeyPagePaths as readonly string[]).includes(request.url.split("?")[0] ?? "")
    )
      return;
    const path = request.url.split("?")[0];
    if (
      request.routeOptions.url === progressReceiver + ":sourceId" ||
      path === BOT_NOTIFICATION_FEED ||
      path === BOT_TICKET_PLANS ||
      path?.startsWith(`${BOT_TICKET_PLANS}/`) ||
      path?.startsWith(`${BOT_TICKET_OPERATIONS}/`) ||
      path?.startsWith(`${BOT_TICKET_CONTEXT}/`)
    )
      return;
    const isBackgroundRead =
      request.method === "GET" &&
      (path === "/api/v1/events" || path === "/api/v1/notifications" || path === "/api/session/heartbeat");
    request.auth = await sessions.resolve(
      readCookie(request, configuredSessionCookie),
      !isBackgroundRead && !(await (await maintenanceService(db)).state()).enabled,
    );
    const renew = async (auth: Auth, issuer: OidcYourSpace, rejected = false) =>
      sessions.renew(
        auth.session,
        async (token, nonce) => {
          const subject = await identitySubject(auth.user.id);
          if (!subject) throw new IdentityProviderError("Session identity missing", true);
          return issuer.refresh(token, nonce, subject, auth.session.mfa);
        },
        rejected,
      );
    const needsRefresh =
      request.auth &&
      liveProvider &&
      config.authProvider === "yourspace" &&
      !sessions.yourspaceToken(request.auth.session);
    if (needsRefresh && request.auth && liveProvider) {
      const auth = request.auth;
      try {
        const renewed = await renew(auth, liveProvider);
        const outage = await sessionOutages!.deadline(auth.session.id);
        if (renewed && (outage === undefined || outage > Date.now())) await sessionOutages!.clear(auth.session.id);
        request.auth = await sessions.resolve(readCookie(request, configuredSessionCookie), false);
      } catch (error) {
        if (error instanceof IdentityProviderError && error.rejected) {
          await sessions.revoke(auth.user.id, auth.session.id);
          request.auth = null;
          reply.header("Set-Cookie", clearSessionCookie(config.secureCookies));
        } else {
          const expiresAt = await sessionOutages!.fail(auth.session.id, auth.session.expiresAt);
          if (expiresAt > Date.now())
            return reply.code(503).send({
              state: "degraded",
              code: "IDENTITY_UNAVAILABLE",
              expiresAt,
              sessionId: auth.session.id,
              requestId: request.id,
            });
          await sessions.revoke(auth.user.id, auth.session.id);
          request.auth = null;
          reply.header("Set-Cookie", clearSessionCookie(config.secureCookies));
        }
      }
    }
    const auth = request.auth;
    if (!auth) return;
    const { session } = auth;
    const outage = await sessionOutages?.deadline(session.id);
    const revoke = async () => {
      await sessions.revoke(auth.user.id, session.id);
      if (outage !== undefined) await sessionOutages?.clear(session.id);
      request.auth = null;
      reply.header("Set-Cookie", clearSessionCookie(config.secureCookies));
    };
    if (readCookie(request, "yws_expired_session") === session.id || (outage !== undefined && outage <= Date.now())) {
      return revoke();
    }
    const heartbeat = path === "/api/session/heartbeat";
    if (!liveProvider || !sessionOutages) return;
    // A suspended tab may miss every heartbeat. Bound freshness on API requests too.
    if (!heartbeat && (!spaceManagesSessions(config) || path?.startsWith("/api/v1/auth/"))) return;
    const probe = async () => {
      const active = heartbeat && hasSessionActivity(request.headers);
      const subject = await identitySubject(auth.user.id);
      const access = sessions.yourspaceToken(session);
      const result = await liveProvider.checkAvailability(access, subject, active);
      if (result !== "token-rejected") return result;
      if (needsRefresh || config.authProvider !== "yourspace" || !subject) return false;
      // Only retry the identity check, never the application's original write.
      try {
        await renew(auth, liveProvider, true);
      } catch (error) {
        if (error instanceof IdentityProviderError && error.rejected) return false;
        throw error;
      }
      const current = await sessions.resolve(readCookie(request, configuredSessionCookie), false);
      if (!current || current.session.id !== session.id) return false;
      const next = sessions.yourspaceToken(current.session);
      if (!next || next === access) return false;
      request.auth = current;
      return (await liveProvider.checkAvailability(next, subject, active)) === true;
    };
    let accepted: boolean;
    const startedAt = Date.now();
    try {
      if (heartbeat || outage !== undefined) {
        accepted = await probe();
        sessionChecks.remember(session.id, accepted, startedAt);
      } else {
        accepted = await sessionChecks.check(session.id, probe);
      }
    } catch {
      const expiresAt = await sessionOutages.fail(session.id, session.expiresAt);
      if (expiresAt <= Date.now()) return revoke();
      if (!heartbeat) return; // A user can still save during the existing outage grace period.
      return reply.code(503).send({
        state: "degraded",
        code: "IDENTITY_UNAVAILABLE",
        expiresAt,
        sessionId: session.id,
        requestId: request.id,
      });
    }
    if (!accepted || session.expiresAt <= Date.now() || (outage !== undefined && outage <= Date.now())) return revoke();
    if (outage !== undefined) await sessionOutages.clear(session.id);
    if (heartbeat && !(await sessions.resolve(readCookie(request, configuredSessionCookie), false)))
      request.auth = null;
  });
  app.get("/api/session/heartbeat", { schema: { hide: true } }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!request.auth) return reply.code(401).send({ code: "unauthenticated", requestId: request.id });
    return { state: "ok", sessionId: request.auth.session.id };
  });
  // Пакет уведомлений на запрос (R-2.27, docs/adr/0024): события копятся до ответа; удачный ответ — одно
  // сообщение на получателя в массовой операции, ошибка — ничего (транзакция откатилась, и рассказывать не о чем).
  const notifications = notifier(db);
  app.addHook("onRequest", (request, _reply, done) => {
    if (!request.url.startsWith("/api/") || request.method === "GET") return done();
    const buffer: NotifyEvent[] = [];
    request.notifyBuffer = buffer;
    notifications.enter(buffer, done);
  });
  // Persist the batch before returning the write. A subsequent GET (or the
  // maintenance drain) must not race a pending PostgreSQL notification write.
  app.addHook("onSend", async (request, reply) => {
    const buffer = request.notifyBuffer;
    if (!buffer?.length) return;
    request.notifyBuffer = [];
    if (reply.statusCode < 400) {
      try {
        await notifications.flush(buffer);
      } catch (error) {
        // The business operation has already committed. A false failure here
        // would prompt the caller to repeat the original change.
        request.log.error({ err: error }, "Could not persist or deliver notifications");
      }
    }
  });
  // Любое удачное изменение через API — сигнал «тикеты поменялись» для живых досок (docs/adr/0022).
  app.addHook("onResponse", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD" || reply.statusCode >= 400) return;
    if (request.routeOptions.url === "/api/v1/tickets/parent-suggestions") return;
    const path = request.url.split("?")[0] ?? "";
    if (
      !path.startsWith("/api/v1/") ||
      path === "/api/v1/admin/maintenance" ||
      path === "/api/v1/admin/backup" ||
      path === "/api/v1/admin/backup/run" ||
      path.startsWith("/api/v1/auth") ||
      path.endsWith("/prefs") ||
      path === BOT_NOTIFICATION_CREDENTIALS ||
      path === BOT_TICKET_CREDENTIALS ||
      path.startsWith(`${BOT_TICKET_BROWSER_PLANS}/`) ||
      path === BOT_TICKET_PLANS ||
      path.startsWith(`${BOT_TICKET_PLANS}/`) ||
      path.startsWith(`${BOT_TICKET_OPERATIONS}/`)
    )
      return;
    ticketsChanged(db, request.auth?.user.id ?? null);
  });
  installMaintenanceRelease();

  if (provider instanceof DevYourSpace) {
    devCatalog = provider.catalog;
    await app.register(devYourSpaceRoutes, { provider });
  }
  // Pin the issuer for legacy YourSpace subjects before any directory writes.
  // Changing providers must not silently transfer existing accounts or rights.
  if (
    config.authProvider === "yourspace" &&
    config.yourspace.mode === "oidc" &&
    !(await (await maintenanceService(db)).state()).enabled
  ) {
    const issuer = config.yourspace.issuer;
    await db.transaction(async () => {
      const previous = (await db.prepare("SELECT value FROM catalog_state WHERE key = 'identity_issuer'").get()) as
        | { value: string }
        | undefined;
      if (previous && previous.value !== issuer)
        throw new Error("YourSpace issuer changed; explicit identity migration required");
      await db
        .prepare(`INSERT INTO catalog_state (key, value) VALUES ('identity_issuer', ?) ON CONFLICT DO NOTHING`)
        .run(issuer);
      await db
        .prepare(
          `INSERT INTO identity_bindings (issuer, subject, user_id)
        SELECT ?, yourspace_subject, id FROM users WHERE yourspace_subject IS NOT NULL ON CONFLICT DO NOTHING`,
        )
        .run(issuer);
    })();
  }
  const catalog =
    options.catalog ??
    devCatalog ??
    (config.authProvider === "external"
      ? new DisabledCatalog()
      : config.yourspace.mode === "oidc"
        ? new YourSpaceCatalog(config.yourspace)
        : await DevCatalog.create(db));

  const catalogSync = new CatalogSync({
    db,
    catalog,
    logger: app.log,
    superadminEmails: config.superadminEmails,
    revokeSessions: async (userId) => await sessions.revokeAll(userId),
  });
  app.decorate("catalogSync", catalogSync);
  app.decorate<Database>("db", db);
  // Первая синхронизация до приёма запросов; недоступный YourSpace не мешает запуску (ошибка — в лог и в отчёт).
  if (config.authProvider === "yourspace") await catalogSync.sync().catch(() => undefined);
  if (catalog instanceof DevCatalog) catalog.onChange(() => void catalogSync.sync().catch(() => undefined));
  app.addHook("onReady", async () => {
    if (config.authProvider === "yourspace") catalogSync.start(config.catalogPollSeconds);
  });
  beforeClose.push(() => catalogSync.stop());

  app.get(
    "/health",
    {
      schema: {
        tags: ["system"],
        summary: "Liveness and database check",
        security: [],
        response: {
          200: {
            type: "object",
            required: ["status", "version", "database"],
            properties: { status: { type: "string" }, version: { type: "string" }, database: { type: "string" } },
          },
          ...problemResponses,
        },
      },
    },
    async () => {
      await db.prepare("SELECT 1").get();
      return { status: "ok", version: VERSION, database: "ok" };
    },
  );

  app.post(
    "/api/v1/client-errors",
    {
      bodyLimit: 16 * 1024,
      schema: {
        tags: ["system"],
        summary: "Report an error that happened in a client",
        security: [],
        body: {
          type: "object",
          required: ["message"],
          additionalProperties: false,
          properties: {
            message: { type: "string", maxLength: 2000 },
            stack: { type: "string", maxLength: 8000 },
            url: { type: "string", maxLength: 2000 },
            client: { type: "string", maxLength: 50 },
          },
        },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      request.log.warn({ clientError: request.body, userId: request.auth?.user.id }, "Client error reported");
      return reply.code(204).send();
    },
  );

  await app.register(authRoutes, { db, config, orm, provider, sessions, catalog: catalogSync });
  await app.register(maintenanceRoutes, { db });
  await app.register(planningRoutes, { db, ...(config.coreSpaceId ? { coreSpaceId: config.coreSpaceId } : {}) });
  await app.register(onboardingRoutes, { db });
  await app.register(apiKeyRoutes, { db, origin: new URL(config.publicUrl).origin, ownerStatus });
  const backups = await backupService(
    db,
    config.backup,
    config.databasePath,
    config.attachmentsPath,
    config.databaseUrl,
  );
  await app.register(backupRoutes, { service: backups });
  app.addHook("onReady", async () => backups.start());
  beforeClose.push(() => backups.stop());
  // The account and its own sessions exist before a first workspace grant.
  // Keep the two collection endpoints empty and deny access to shared catalogues,
  // direct links and writes until the user can actually see a workspace.
  const workspaceAccess = accessService(db);
  app.addHook("preHandler", async (request) => {
    const viewer = request.auth?.user;
    const path = request.routeOptions.url;
    if (!viewer || viewer.role === "superadmin" || !path?.startsWith("/api/v1/")) return;
    if (
      path === "/api/v1/me" ||
      path.startsWith("/api/v1/me/sessions") ||
      path.startsWith("/api/v1/auth/") ||
      path === "/api/v1/products" ||
      path === "/api/v1/spaces-deleted" ||
      path.startsWith("/api/v1/space-lifecycle-plans/") ||
      /^\/api\/v1\/spaces\/:id\/lifecycle(?:\/|$)/.test(path)
    )
      return;
    const read = request.method === "GET" || request.method === "HEAD";
    // The public maintenance indicator is read before the account-only screen mounts.
    if (read && (path === "/api/v1/maintenance" || path === "/api/v1/spaces" || path === "/api/v1/boards")) return;
    await workspaceAccess.checkWorkspace(viewer, read && path !== "/api/v1/events", read && path.includes("/:"));
  });
  await app.register(accessRoutes, { db });
  // Root hooks also observe API handlers registered as sibling plugins.
  const webhook = monitorWebhook(process.env.YOURTASK_OPS_WEBHOOK);
  await monitorRoutes(app, {
    db,
    paths: {
      ...dataVolumes(config.databasePath, config.attachmentsPath),
      ...(config.backup.destination ? { backup: config.backup.destination, staging: tmpdir() } : {}),
    },
    enabled: config.profile === "production",
    ...(webhook ? { webhook } : {}),
    backupStale: async () => {
      const settings = await backups.state();
      return (
        settings.enabled &&
        (!settings.configured ||
          Boolean(settings.lastError) ||
          (settings.lastSuccessAt ? Date.now() - Date.parse(settings.lastSuccessAt) : process.uptime() * 1000) >
            26 * 3_600_000)
      );
    },
  });
  await app.register(spaceRoutes, { db });
  await app.register(spaceExportRoutes, {
    db,
    keyPrefix: config.ticketKeyPrefix,
    attachmentsPath: config.attachmentsPath,
  });
  await app.register(spaceTemplateRoutes, { db });
  await app.register(peopleRoutes, { db, catalog: catalogSync });
  await app.register(catalogRoutes, { db, sync: catalogSync, exportToken: config.catalogExportToken });
  const attachments = attachmentService(db, config.attachmentsPath, config.ticketKeyPrefix);
  await app.register(yourDashRoutes, {
    registerFileTransfers,
    db,
    registerProductManagement,
    publicKey: config.yourDashDelegationPublicKey,
    attachments,
    workloadCapacity: config.workloadCapacity,
    publicUrl: config.publicUrl,
    ...(config.coreSpaceId ? { coreSpaceId: config.coreSpaceId } : {}),
    keyPrefix: config.ticketKeyPrefix,
  });
  await app.register(yourSpaceProfileOrgRoutes, { db, publicKey: config.yourSpaceDelegationPublicKey });
  await app.register(botNotificationRoutes, { db, orm, secretKey: config.secretKey });
  await app.register(botTicketEditRoutes, { db, orm, secretKey: config.secretKey, keyPrefix: config.ticketKeyPrefix });
  await app.register(groupRoutes(GUILDS), { db });
  await app.register(groupRoutes(FEATURE_TEAMS), { db });
  await app.register(dimensionRoutes, { db });
  await app.register(scaleRoutes, { db });
  await app.register(fieldRoutes, { db });
  await app.register(typeRoutes, { db });
  await app.register(schemeRoutes, { db });
  await app.register(workflowBindingsRoutes, { db });
  await app.register(sprintRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(automationRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(ticketRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(sourceLinkRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(reworkRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(sharedWorkRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(tagRoutes, { db });
  await app.register(historyRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  // YourWiki (YT-12, docs/adr/0018): заглушка в разработке, API по контракту WK-02 в бою.
  const wiki: YourWiki | null =
    config.yourwiki.mode === "dev"
      ? await DevYourWiki.create(db, `${config.publicUrl}${DEV_YOURWIKI_PATH}`)
      : config.yourwiki.mode === "api"
        ? new YourWikiApi(config.yourwiki.url, 3000, {
            apiUrl: config.yourwiki.apiUrl ?? config.yourwiki.url,
            accessToken: (token) => {
              if (!(provider instanceof OidcYourSpace)) throw new Error("Wiki delegation requires OIDC");
              return provider.wikiAccessToken(token);
            },
          })
        : null;
  if (wiki instanceof DevYourWiki) {
    const dev = provider instanceof DevYourSpace ? provider : null;
    await app.register(devYourWikiRoutes, { db, wiki, userinfo: (token) => dev?.userinfo(token) ?? null });
  }
  await app.register(attachmentRoutes, { service: attachments });
  // Корзина и след родителя (YT-14, docs/adr/0020): очистка по сроку — системным правилом.
  const trash = createTrash(db, config.ticketKeyPrefix, config.attachmentsPath);
  app.decorate("trash", trash);
  registerConsolidation(app, db, config.ticketKeyPrefix);
  registerSpaceLifecycle(app, db);
  await app.register(trashRoutes, { service: trash, sweepMs: config.trashSweepMinutes * 60_000 });
  // TQL, полнотекст и сохранённые фильтры (YT-15, docs/adr/0021).
  await app.register(tqlRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  // Уведомления и очередь событий (YT-18, docs/adr/0024): колокольчик — канал очереди; вне production — ещё
  // тестовый адаптер, который получает те же сообщения.
  const testChannel = config.profile === "production" ? null : new TestChannel();
  if (testChannel) notifier(db).register(testChannel);
  app.decorate("notificationsTest", testChannel);
  const { sendmailPath, from, batchMinutes } = config.notificationEmail;
  if (sendmailPath) {
    const worker = createEmailWorker(db, {
      transport: options.notificationEmailTransport ?? createSendmailTransport(sendmailPath),
      publicUrl: config.publicUrl,
      from,
      batchMs: batchMinutes * 60_000,
    });
    notifier(db).enableEmailQueue();
    const scheduled = scheduleMaintenance(
      db,
      60000,
      () => worker.run(),
      () => app.log.error("Notification email worker failed"),
    );
    beforeClose.push(async () => {
      await scheduled.stop();
      await worker.close().catch(() => app.log.error("Notification email worker failed while stopping"));
    });
  }
  await app.register(notificationRoutes, { db, testChannel, retryMs: 60_000, emailAvailable: Boolean(sendmailPath) });
  // Доски и зоны, живые изменения (YT-16, docs/adr/0022).
  await app.register(wipRoutes, { db });
  await app.register(boardRoutes, {
    db,
    keyPrefix: config.ticketKeyPrefix,
    streamSessionActive: async (request) =>
      (await sessions.resolve(readCookie(request, configuredSessionCookie), false))?.session.id ===
      request.auth?.session.id,
  });
  await app.register(boardTemplateRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  await app.register(processHintRoutes, {
    db,
    wikiBase: config.yourwiki.mode === "api" ? config.yourwiki.url : config.siteUrls.yourwiki,
  });
  await app.register(progressRoutes, {
    db,
    keyPrefix: config.ticketKeyPrefix,
    publicUrl: config.publicUrl,
    ownerCheck: checkProgressOwner,
  });
  await app.register(milestoneRoutes, { db });
  await app.register(pinnedLinkRoutes, { db, keyPrefix: config.ticketKeyPrefix });
  // Переключатель сайтов YourSpace (docs/site-switcher.md в YourSpace).
  await app.register(productRoutes, {
    yourspaceUrl: config.yourspaceUrl,
    publicUrl: config.publicUrl,
    siteUrls: config.siteUrls,
    dashDelegation: Boolean(config.yourDashDelegationPublicKey),
    devStub: provider instanceof DevYourSpace,
    ...(options.productsFetch ? { fetch: options.productsFetch } : {}),
  });
  await app.register(linkRoutes, {
    db,
    keyPrefix: config.ticketKeyPrefix,
    wiki,
    linkPreviewPrivate: config.linkPreviewPrivate,
    sessions,
  });

  const webRoot = options.webRoot ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
  const serveWeb = existsSync(webRoot);
  const firstOrigin = process.env.YOURTASK_FIRST_SSO_ORIGIN;
  const firstVisit =
    firstOrigin === undefined
      ? ""
      : `<meta name="yourtask-first-sso-origin" content="${firstOrigin === new URL(config.publicUrl).origin ? firstOrigin : ""}">`;
  const page =
    serveWeb && existsSync(webRoot + "/index.html")
      ? readFileSync(webRoot + "/index.html", "utf8").replace(
          "<head>",
          () =>
            `<head>${firstVisit}<meta name="yws-accent-sharing" content="${encodeURIComponent(process.env.YWS_ACCENT_SHARING ?? "")}">`,
        )
      : null;
  if (serveWeb) await app.register(fastifyStatic, { root: webRoot, wildcard: false, globIgnore: ["index.html"] });
  if (page)
    for (const route of ["/", "/index.html"]) app.get(route, (_req, reply) => reply.type("text/html").send(page));
  app.setNotFoundHandler((request, reply) => {
    const isPageNavigation =
      serveWeb &&
      request.method === "GET" &&
      !request.url.startsWith("/api/") &&
      request.headers.accept?.includes("text/html") === true;
    if (isPageNavigation && page) return reply.type("text/html").send(page);
    return sendProblem(
      request,
      reply,
      404,
      "not_found",
      `Route ${request.method} ${request.url.split("?")[0]} not found`,
    );
  });

  return app;
}
