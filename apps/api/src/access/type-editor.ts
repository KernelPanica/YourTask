import type { Auth } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { accessService } from "./service.js";

/** Only an effective, unfiltered role may edit the shared type catalogue. */
export async function catalogueCapabilities(db: Database, auth: Auth) {
  const { session, user } = auth;
  if (user.role === "superadmin") {
    const system = session.mfa;
    return { hasWorkspaceAccess: true, canEditTicketTypes: system, canAdminister: system };
  }
  const access = accessService(db);
  const ctx = await access.context(user);
  return {
    hasWorkspaceAccess: await access.hasWorkspaceAccess(user, ctx),
    canEditTicketTypes: access.managesTypes(ctx),
    canAdminister: access.isAdmin(ctx),
  };
}

export async function canEditTicketTypes(db: Database, auth: Auth): Promise<boolean> {
  return (await catalogueCapabilities(db, auth)).canEditTicketTypes;
}
