import type { Database } from "../db/index.js";
import type { TicketService } from "../tickets/service.js";
import type { UserRow } from "../auth/sessions.js";
import { isApplicationAdministrator } from "../access/policy.js";
import type { ViewerContext } from "../access/service.js";
import { forbidden } from "../access/service.js";
import { AppError } from "../errors.js";
import { listYourDashPeople } from "./yourdash-people.js";

const columns = new Set(["username", "displayName", "roleTitle", "city", "timezone", "teams", "guilds"]);

export function canExportRoster(ctx: ViewerContext) {
  return (
    ctx.superadmin ||
    ctx.grants.some((grant) => isApplicationAdministrator(grant) && grant.rights.export?.includes("all") === true)
  );
}

/** No profile values or subject identifiers cross the audit boundary. */
export async function rosterExport(
  db: Database,
  tickets: TicketService,
  viewer: UserRow,
  input: { subjectIds: string[]; columns: string[]; audit: boolean },
) {
  if (
    !Array.isArray(input.subjectIds) ||
    !input.subjectIds.length ||
    input.subjectIds.length > 10000 ||
    new Set(input.subjectIds).size !== input.subjectIds.length ||
    input.subjectIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
    !Array.isArray(input.columns) ||
    !input.columns.length ||
    new Set(input.columns).size !== input.columns.length ||
    input.columns.some((key) => !columns.has(key)) ||
    typeof input.audit !== "boolean"
  )
    throw new AppError(400, "validation_failed", "Invalid roster selection");
  return db.transaction(async () => {
    const ctx = await tickets.access.context(viewer);
    if (!tickets.access.isAdmin(ctx) || !canExportRoster(ctx)) throw forbidden("export");
    const scope = await listYourDashPeople(db, viewer.yourspaceSubject ?? "", "current");
    const visible = new Set(scope?.items.map((person) => person.subject));
    if (!scope || input.subjectIds.some((id) => !visible.has(id))) throw forbidden("export");
    if (input.audit)
      await tickets.access.log(viewer, "export.yourdash.roster", {
        count: input.subjectIds.length,
        format: "json",
        columnCount: input.columns.length,
      });
    return { allowed: true };
  })();
}
