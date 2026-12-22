import type { FastifyRequest } from "fastify";
import { requireAuth, requireSuperadmin } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { accessService, forbidden } from "./service.js";

/** Only application-level operations use this helper. The platform controls keep requireSuperadmin and MFA. */
export async function requireAdministrator(request: FastifyRequest, db: Database) {
  const auth = requireAuth(request);
  if (auth.user.role === "superadmin") return requireSuperadmin(request);
  const access = accessService(db);
  if (!access.isAdmin(await access.context(auth.user))) throw forbidden("administer");
  return auth;
}
