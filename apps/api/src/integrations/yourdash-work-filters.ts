import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { largeRead } from "../db/request-scheduling.js";
import type { TicketService } from "../tickets/service.js";

type Option = { id: string; name: string };

/** Facets of active, fully readable work, independent of the current search/page.
 * Raw IDs are TQL selectors; callers must quote them as string literals.
 * Seek batches keep ACL evaluation bounded without hydrating tickets or history.
 */
export async function readYourDashWorkFilters(db: Database, tickets: TicketService, identify: () => Promise<UserRow>) {
  return largeRead(db, () =>
    db.transaction(async () => {
      if (db.dialect === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      const viewer = await identify();
      const ctx = await tickets.access.context(viewer);
      const visibleSpaces = await tickets.access.visibleSpaceIds(viewer, ctx);
      const spaceIds = new Set<string>();
      const teamIds = new Set<string>();
      const assigneeIds = new Set<string>();
      let after: string | undefined;
      for (;;) {
        const rows = (await db
          .prepare(
            `SELECT t.id, t.space_id, ${jsonExtract(db)}(t.field_values, '$.team') AS team
        FROM tickets t WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.is_test = 0
        AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id)
        ${after === undefined ? "" : "AND t.id > ?"} ORDER BY t.id LIMIT 500`,
          )
          .all(...(after === undefined ? [] : [after]))) as { id: string; space_id: string; team: string | null }[];
        if (!rows.length) break;
        const access = await tickets.access.evaluateMany(
          viewer,
          rows.map((row) => row.id),
          ctx,
        );
        const profiles = new Map<string, Set<string>>();
        for (const acc of access.values())
          if (acc.level === "full") profiles.set([...acc.profiles].sort().join(","), acc.profiles);
        const masks = await tickets.access.maskedFieldsFor(profiles);
        const readableAssignees: string[] = [];
        for (const row of rows) {
          const acc = access.get(row.id);
          if (acc?.level !== "full" || (visibleSpaces !== "all" && !visibleSpaces.has(row.space_id))) continue;
          const hidden = masks.get([...acc.profiles].sort().join(","))!;
          spaceIds.add(row.space_id);
          if (!hidden.has("team") && typeof row.team === "string") teamIds.add(row.team);
          if (!hidden.has("assignee")) readableAssignees.push(row.id);
        }
        if (readableAssignees.length) {
          const people = (await db
            .prepare(
              `SELECT DISTINCT p.user_id AS id FROM ticket_people p
          JOIN ${jsonEach(db)}(?) j ON j.value = p.ticket_id WHERE p.role = 'assignee'`,
            )
            .all(JSON.stringify(readableAssignees))) as { id: string }[];
          for (const person of people) assigneeIds.add(person.id);
        }
        after = rows[rows.length - 1]!.id;
        if (rows.length < 500) break;
      }
      async function options(table: "spaces" | "feature_teams" | "users", ids: Set<string>): Promise<Option[]> {
        if (!ids.size) return [];
        return (await db
          .prepare(
            `SELECT e.id, e.name FROM ${table} e
        JOIN ${jsonEach(db)}(?) j ON j.value = e.id WHERE e.is_test = 0
        ${table === "users" ? "AND e.deactivated_at IS NULL" : ""}
        ORDER BY lower(e.name), e.id`,
          )
          .all(JSON.stringify([...ids]))) as Option[];
      }
      return {
        spaces: await options("spaces", spaceIds),
        featureTeams: await options("feature_teams", teamIds),
        assignees: await options("users", assigneeIds),
      };
    })(),
  );
}
