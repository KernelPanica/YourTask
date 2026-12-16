import { isPostgresDatabase } from "../db/capabilities.js";
import { jsonEach } from "../db/product-sql.js";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import type { SavedFilter } from "@yourtask/contracts";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { AppError, problemResponses } from "../errors.js";
import { notifier } from "../notifications/service.js";
import type { TqlService } from "../tickets/tql.js";

interface SubscriptionRow {
  id: string;
  filter_id: string;
  user_id: string;
  query_snapshot: string;
  space_id_snapshot: string | null;
  created_at: number;
}

/** Saved selections use the same parser, matcher and visibility rules as interactive search. */
export function filterSubscriptions(db: Database, tql: TqlService) {
  let afterId = "";
  const notifications = notifier(db);
  const drizzle = orm(db);
  const rowFor = (userId: string, filterId: string) =>
    db.prepare("SELECT * FROM filter_subscriptions WHERE user_id = ? AND filter_id = ?").get(userId, filterId) as
      | SubscriptionRow
      | undefined;
  function visibleFilter(viewer: UserRow, id: string): SavedFilter {
    const filter = tql.filters(viewer, undefined, id)[0];
    if (!filter) throw new AppError(404, "not_found", "Filter not found");
    return filter;
  }
  const matching = (viewer: UserRow, filter: SavedFilter) => {
    const { ids, accs } = tql.match(viewer, tql.parse(filter.query), { spaceId: filter.spaceId ?? undefined });
    // Notifications require full ticket access, including for an empty query matching title-only cards.
    return ids.filter((id) => accs.get(id)?.level === "full");
  };
  const remember = db.prepare(
    `INSERT INTO filter_subscription_matches (subscription_id, ticket_id)
     SELECT ?, value FROM ${jsonEach(db)}(?) WHERE 1=1 ON CONFLICT DO NOTHING`,
  );
  function seed(row: SubscriptionRow, filter: SavedFilter, ids: string[]) {
    // Queued messages reference the old identity: rotating it also invalidates pending mail for the old query.
    db.prepare("DELETE FROM filter_subscriptions WHERE id = ?").run(row.id);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO filter_subscriptions
       (id, filter_id, user_id, query_snapshot, space_id_snapshot, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, row.filter_id, row.user_id, filter.query, filter.spaceId, row.created_at, Date.now());
    remember.run(id, JSON.stringify(ids));
  }

  return {
    get(viewer: UserRow, filterId: string) {
      visibleFilter(viewer, filterId);
      return { enabled: Boolean(rowFor(viewer.id, filterId)) };
    },
    subscribe(viewer: UserRow, filterId: string) {
      const filter = visibleFilter(viewer, filterId);
      db.transaction(() => {
        if (rowFor(viewer.id, filterId)) return;
        const ids = matching(viewer, filter);
        const now = Date.now();
        const id = randomUUID();
        db.prepare(
          `INSERT INTO filter_subscriptions
           (id, filter_id, user_id, query_snapshot, space_id_snapshot, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, filterId, viewer.id, filter.query, filter.spaceId, now, now);
        remember.run(id, JSON.stringify(ids));
      })();
      return { enabled: true };
    },
    unsubscribe(viewer: UserRow, filterId: string) {
      visibleFilter(viewer, filterId);
      db.prepare("DELETE FROM filter_subscriptions WHERE user_id = ? AND filter_id = ?").run(viewer.id, filterId);
      return { enabled: false };
    },
    /** Called periodically as date functions and directory/permission changes also affect selections. */
    scan() {
      const started = performance.now();
      let rows = db
        .prepare("SELECT * FROM filter_subscriptions WHERE id > ? ORDER BY id LIMIT 25")
        .all(afterId) as SubscriptionRow[];
      if (!rows.length && afterId) {
        afterId = "";
        rows = db.prepare("SELECT * FROM filter_subscriptions ORDER BY id LIMIT 25").all() as SubscriptionRow[];
      }
      let matched = 0;
      for (const row of rows) {
        afterId = row.id;
        try {
          db.transaction(() => {
            // Competing worker processes must establish one durable match baseline.
            if (
              isPostgresDatabase(db) &&
              !db.prepare("SELECT id FROM filter_subscriptions WHERE id = ? FOR UPDATE").get(row.id)
            )
              return;
            const viewer = drizzle.select().from(users).where(eq(users.id, row.user_id)).get() as UserRow | undefined;
            if (!viewer || viewer.deactivatedAt !== null) return;
            const filter = visibleFilter(viewer, row.filter_id);
            const ids = matching(viewer, filter);
            // Changing a saved query establishes a new baseline, without mailing its historical results.
            if (filter.query !== row.query_snapshot || filter.spaceId !== row.space_id_snapshot) {
              seed(row, filter, ids);
              return;
            }
            const added = (
              db
                .prepare(
                  `SELECT value AS id FROM ${jsonEach(db)}(?) candidate
               WHERE NOT EXISTS (SELECT 1 FROM filter_subscription_matches seen
                 WHERE seen.subscription_id = ? AND seen.ticket_id = candidate.value)
               LIMIT 500`,
                )
                .all(JSON.stringify(ids), row.id) as { id: string }[]
            ).map((item) => item.id);
            if (!added.length) return;
            remember.run(row.id, JSON.stringify(added));
            notifications.flush(
              [
                {
                  kind: "filter_matched",
                  actorId: null,
                  recipients: [viewer.id],
                  filterSubscriptionId: row.id,
                  entries: added.map((ticketId) => ({ ticketId })),
                },
              ],
              { dispatch: false },
            );
            matched += added.length;
          })();
        } catch (error) {
          // A removed field/value or revoked permission must not break other people's subscriptions.
          if (!(error instanceof AppError)) throw error;
        }
        // Yield between selections; one permission-checked query is the smallest atomic unit.
        if (performance.now() - started >= 250) break;
      }
      notifications.dispatch();
      return { matched };
    },
  };
}

export type FilterSubscriptions = ReturnType<typeof filterSubscriptions>;

export const filterSubscriptionRoutes: FastifyPluginAsync<{ subscriptions: FilterSubscriptions }> = async (
  app,
  { subscriptions },
) => {
  const schema = {
    tags: ["search"],
    params: { type: "object", required: ["id"], properties: { id: { type: "string", maxLength: 64 } } },
    response: {
      200: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } },
      ...problemResponses,
    },
  } as const;
  app.get(
    "/api/v1/filters/:id/subscription",
    { schema: { ...schema, summary: "My saved-filter subscription" } },
    async (request) => subscriptions.get(requireAuth(request).user, (request.params as { id: string }).id),
  );
  app.put(
    "/api/v1/filters/:id/subscription",
    { schema: { ...schema, summary: "Subscribe to new visible matches; seed current results silently" } },
    async (request) => subscriptions.subscribe(requireAuth(request).user, (request.params as { id: string }).id),
  );
  app.delete(
    "/api/v1/filters/:id/subscription",
    { schema: { ...schema, summary: "Unsubscribe from this saved filter" } },
    async (request) => subscriptions.unsubscribe(requireAuth(request).user, (request.params as { id: string }).id),
  );
};
