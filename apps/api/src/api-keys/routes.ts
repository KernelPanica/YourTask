import { apiSessionHeartbeatCss, apiSessionHeartbeatScript } from "@yourworkspace/client/api-session-heartbeat";
import { apiKeyColorMode, apiKeyPaletteCss } from "../api-key-palette.js";
import {
  submitApiKeyForm,
  apiKeyRevokeRedirect,
  apiSessionScriptPath,
  apiKeyThemePath,
  apiKeyThemeScript,
} from "@yourworkspace/service/api-key-management";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { requireSuperadmin } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import {
  apiKeyCssPath,
  apiKeyPagePaths,
  apiKeyStyles,
  renderApiKeyManagement,
} from "@yourworkspace/service/api-key-management";
import { apiKeyListOperation } from "./scope.js";
import { externalTicketPath, productApiKeys } from "./service.js";

// The body is not available during onRequest. Reject unauthorized actors before
// parsing it; requireSuperadmin rechecks the full existing CSRF policy afterward.
async function adminBeforeBody(request: FastifyRequest) {
  const auth = request.auth;
  if (!auth) throw new AppError(401, "unauthenticated");
  if (auth.user.role !== "superadmin") throw new AppError(403, "forbidden");
  if (!auth.session.mfa) throw new AppError(403, "mfa_required");
}
const scopeDescription =
  "Только чтение: tickets:read — GET /api/v1/external/tickets/:key (номер и выбранные поля карточки в отмеченных пространствах). tickets:list — GET /api/v1/external/tickets (до 100 карточек). Без права изменений и доступа к другим API.";

export const apiKeyRoutes: FastifyPluginAsync<{
  db: Database;
  origin: string;
  ownerStatus?: ((id: string) => Promise<boolean>) | undefined;
}> = async (app, { db, origin, ownerStatus }) => {
  const keys = productApiKeys(db);
  app.get(apiSessionScriptPath, { schema: { hide: true } }, async (_request, reply) =>
    reply.type("text/javascript; charset=utf-8").send(apiSessionHeartbeatScript("/login", "returnTo")),
  );
  app.get(apiKeyThemePath, { schema: { hide: true } }, async (_request, reply) =>
    reply.type("text/javascript; charset=utf-8").send(apiKeyThemeScript("YourTask", apiKeyColorMode)),
  );
  app.get(apiKeyCssPath, { schema: { hide: true } }, async (_request, reply) =>
    reply
      .type("text/css; charset=utf-8")
      .header("Cache-Control", "no-store")
      .send(apiKeyPaletteCss + "\n" + apiKeyStyles + "\n" + apiSessionHeartbeatCss),
  );
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 8192 },
    (_request, body, done) => {
      const entries = [...new URLSearchParams(body as string)];
      if (new Set(entries.map(([name]) => name)).size !== entries.length) return done(new AppError(400, "bad_request"));
      done(null, Object.fromEntries(entries));
    },
  );
  for (const path of apiKeyPagePaths) {
    app.get(path, { schema: { hide: true } }, async (request, reply) => {
      if (!request.auth) return reply.header("Cache-Control", "no-store").redirect("/login?returnTo=%2FAPI", 303);
      const auth = requireSuperadmin(request);
      return reply
        .header("Cache-Control", "no-store")
        .header("Referrer-Policy", "same-origin")
        .type("text/html; charset=utf-8")
        .send(
          renderApiKeyManagement({
            product: "YourTask",
            keys: await keys.list(auth.user.id),
            connections: await keys.connections(),
            groups: await keys.groups(auth.user.isTest),
            csrfToken: auth.session.csrfToken,
            scopeDescription,
          }),
        );
    });
    app.post(path, { schema: { hide: true }, bodyLimit: 8192, onRequest: adminBeforeBody }, async (request, reply) => {
      const body = request.body as Record<string, unknown> | undefined;
      if (
        !request.headers["content-type"]?.startsWith("application/x-www-form-urlencoded") ||
        !body ||
        typeof body !== "object"
      )
        throw new AppError(400, "bad_request", "Submit the API key form");
      // Same-origin forms use the session CSRF value rendered on GET /API.
      if (request.headers.origin && request.headers.origin !== origin) throw new AppError(403, "csrf_invalid");
      request.headers["x-yourtask-csrf"] = typeof body.csrfToken === "string" ? body.csrfToken : "";
      const auth = requireSuperadmin(request);
      if (
        Object.keys(request.query as object).length ||
        Object.keys(body).some(
          (name) => !name.startsWith("grant.") && !["action", "label", "expiresAt", "id", "csrfToken"].includes(name),
        )
      )
        throw new AppError(400, "bad_request");
      reply.header("Cache-Control", "no-store").header("Referrer-Policy", "same-origin");
      try {
        const result = await submitApiKeyForm(body, {
          groups: await keys.groups(auth.user.isTest),
          issue: async (label, expiry, _ttl, choices) => await keys.issue(auth.user, label, expiry, choices),
          update: async (id, label, expiry, _ttl, choices) => await keys.update(auth.user, id, label, expiry, choices),
          revoke: async (id) => await keys.revoke(auth.user, id),
        });
        if (result.kind === "revoked" || result.kind === "updated")
          return reply.redirect(apiKeyRevokeRedirect.location, apiKeyRevokeRedirect.status);
        if (result.kind === "invalid") throw new AppError(400, "bad_request", result.message);
        const issuedToken = result.token;
        return reply.type("text/html; charset=utf-8").send(
          renderApiKeyManagement({
            product: "YourTask",
            keys: await keys.list(auth.user.id),
            connections: await keys.connections(),
            groups: await keys.groups(auth.user.isTest),
            issuedToken,
            csrfToken: auth.session.csrfToken,
            scopeDescription,
          }),
        );
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return reply
          .code(error.status)
          .type("text/html; charset=utf-8")
          .send(
            renderApiKeyManagement({
              product: "YourTask",
              keys: await keys.list(auth.user.id),
              connections: await keys.connections(),
              groups: await keys.groups(auth.user.isTest),
              csrfToken: auth.session.csrfToken,
              scopeDescription,
              error:
                error.status === 404
                  ? "Ключ не найден или уже отозван. Обновите список."
                  : error.status === 400
                    ? "Проверьте название, срок (будущая дата UTC или без срока), операции и выбор хотя бы одного доступного пространства."
                    : "Недостаточно прав для управления ключами.",
            }),
          );
      }
    });
  }
  app.get(
    "/api/v1/external/tickets",
    {
      schema: {
        tags: ["integrations"],
        summary: "List up to 100 scoped ticket summaries",
        security: [{ productApiKey: [] }],
        response: { ...problemResponses },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const token = /^Bearer ([^ ]+)$/i.exec(request.headers.authorization ?? "")?.[1];
      try {
        if (ownerStatus) {
          const owner = await keys.ownerForToken(token, apiKeyListOperation);
          if (!owner) throw new AppError(401, "unauthenticated");
          let active: boolean;
          try {
            active = await ownerStatus(owner);
          } catch {
            throw new AppError(503, "identity_provider_error", "Current identity status is unavailable");
          }
          if (!active) throw new AppError(401, "unauthenticated");
        }
        return await keys.ticketList(token);
      } catch (error) {
        if (error instanceof AppError && error.status === 401) reply.header("WWW-Authenticate", "Bearer");
        throw error;
      }
    },
  );
  app.get(
    externalTicketPath,
    {
      schema: {
        tags: ["integrations"],
        summary: "Read ticket summary with a local tickets:read API key",
        security: [{ productApiKey: [] }],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string", minLength: 1, maxLength: 128 } },
        },
        response: { ...problemResponses },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const token = /^Bearer ([^ ]+)$/i.exec(request.headers.authorization ?? "")?.[1];
      try {
        if (ownerStatus) {
          const owner = await keys.ownerForToken(token);
          if (!owner) throw new AppError(401, "unauthenticated");
          let active: boolean;
          try {
            active = await ownerStatus(owner);
          } catch {
            throw new AppError(503, "identity_provider_error", "Current identity status is unavailable");
          }
          if (!active) throw new AppError(401, "unauthenticated");
        }
        return await keys.ticket(token, (request.params as { key: string }).key);
      } catch (error) {
        if (error instanceof AppError && error.status === 401) reply.header("WWW-Authenticate", "Bearer");
        throw error;
      }
    },
  );
};
