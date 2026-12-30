import { randomUUID } from "node:crypto";
import type { SpaceLifecycleReview, SpaceLifecycleInventory, SpaceLifecyclePlan } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { wholeSpace, isApplicationAdministrator } from "../access/policy.js";
import { AppError } from "../errors.js";
import { currentActor, digest, securityDigest } from "../consolidation/state.js";
import { recordSecurityEvent } from "../security/audit.js";
import { visibleSql } from "../directory/common.js";

type Row = Record<string, string | number | null>;
const categories = {
  boards: ["boards", "space_id"],
  filters: ["saved_filters", "space_id"],
  milestones: ["space_milestones", "space_id"],
  statusSchemes: ["status_schemes", "space_id"],
  boardTemplates: ["board_templates", "space_id"],
  templateInstances: ["space_template_instances", "space_id"],
  templateSnapshot: ["space_template_installs", "space_id"],
  automationRules: ["automation_rules", "space_id"],
  schedules: ["automation_schedules", "space_id"],
  pinnedLinks: ["pinned_links", "space_id"],
  grants: ["access_grants", "space_id"],
  profiles: ["access_profiles", "home_space_id"],
  products: ["tracked_products", "space_id"],
  converters: ["estimate_converter_entries", "space_id"],
} as const;
interface PlanRow {
  id: string;
  actor_id: string;
  space_id: string;
  kind: "delete" | "restore";
  state: string;
  payload: string;
  proof: string;
  expires_at: number;
}
const conflict = (message: string) => new AppError(409, "conflict", message);
export function spaceLifecycleService(db: Database) {
  const access = accessService(db);
  async function admin(viewer: UserRow, id: string) {
    viewer = await currentActor(db, viewer);
    const row = (await db.prepare(`SELECT * FROM spaces WHERE id=? AND ${visibleSql(viewer)}`).get(id)) as
      | Row
      | undefined;
    if (!row) throw new AppError(404, "not_found", "Space not found");
    const ctx = await access.context(viewer);
    // Use retained grants for recovery; ordinary active-space management stays denied.
    const allowed =
      ctx.superadmin ||
      ctx.grants.some(
        (g) =>
          wholeSpace(g, id, ctx.policies.get(id)) &&
          (isApplicationAdministrator(g) ||
            (g.spaceId === id && g.rights.grant?.includes("all") && g.rights.manage_roles?.includes("all"))),
      );
    if (!allowed)
      throw new AppError(
        403,
        "forbidden",
        "Only an authorized administrator of this space may review its deletion or recovery",
      );
    return { viewer, row };
  }
  async function rows(id: string) {
    const result: Record<string, Row[]> = {};
    for (const [kind, [table, column]] of Object.entries(categories))
      result[kind] = ((await db.prepare(`SELECT * FROM ${table} WHERE ${column}=?`).all(id)) as Row[]).sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
      );
    result.boardPins = (await db
      .prepare("SELECT p.* FROM pinned_links p JOIN boards b ON b.id=p.board_id WHERE b.space_id=? ORDER BY p.id")
      .all(id)) as Row[];
    result.tickets = (await db.prepare("SELECT * FROM tickets WHERE space_id=? ORDER BY id").all(id)) as Row[];
    result.redirects = (await db
      .prepare(
        "SELECT r.* FROM ticket_redirects r JOIN tickets t ON t.id=r.source_id WHERE t.space_id=? ORDER BY r.source_id",
      )
      .all(id)) as Row[];
    for (const [kind, sql] of Object.entries({
      sharedFilters:
        "SELECT c.* FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id WHERE b.space_id=? ORDER BY c.id",
      savedFilterPins:
        "SELECT a.* FROM board_saved_filters a JOIN boards b ON b.id=a.board_id WHERE b.space_id=? ORDER BY a.board_id,a.filter_id",
      hierarchyViews:
        "SELECT h.* FROM board_hierarchy_views h JOIN boards b ON b.id=h.board_id WHERE b.space_id=? ORDER BY h.id",
      personalViews:
        "SELECT p.* FROM board_prefs p JOIN boards b ON b.id=p.board_id WHERE b.space_id=? ORDER BY p.board_id,p.user_id",
      sprints: "SELECT sp.* FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE b.space_id=? ORDER BY sp.id",
    }))
      result[kind] = (await db.prepare(sql).all(id)) as Row[];
    // Known ticket references are part of the proof even for retained redirect tombstones.
    // Never enumerate remote Wiki or third-party backlinks, or fetch their content here.
    for (const [kind, table] of Object.entries({
      historyEntries: "ticket_history",
      comments: "ticket_comments",
      attachments: "attachments",
      peopleAssignments: "ticket_people",
      visibilityRules: "ticket_visibility_allow",
      legacyAliases: "import_ticket_aliases",
      sourceLinks: "ticket_source_links",
    }))
      result[kind] = (await db
        .prepare(`SELECT r.* FROM ${table} r JOIN tickets t ON t.id=r.ticket_id WHERE t.space_id=?`)
        .all(id)) as Row[];
    for (const [kind, sql] of Object.entries({
      documentReferences:
        "SELECT w.* FROM ticket_web_links w JOIN tickets t ON t.id=w.ticket_id WHERE t.space_id=? AND w.kind='yourwiki'",
      externalLinks:
        "SELECT w.* FROM ticket_web_links w JOIN tickets t ON t.id=w.ticket_id WHERE t.space_id=? AND w.kind='web'",
      ticketLinks:
        "SELECT l.* FROM ticket_links l WHERE l.from_id IN(SELECT id FROM tickets WHERE space_id=?) OR l.to_id IN(SELECT id FROM tickets WHERE space_id=?)",
      hierarchyLinks:
        "SELECT p.* FROM ticket_parents p WHERE p.parent_id IN(SELECT id FROM tickets WHERE space_id=?) OR p.child_id IN(SELECT id FROM tickets WHERE space_id=?)",
    }))
      result[kind] = (await db
        .prepare(sql)
        .all(...(kind === "ticketLinks" || kind === "hierarchyLinks" ? [id, id] : [id]))) as Row[];
    for (const kind of [
      "historyEntries",
      "comments",
      "attachments",
      "peopleAssignments",
      "visibilityRules",
      "legacyAliases",
      "sourceLinks",
      "documentReferences",
      "externalLinks",
      "ticketLinks",
      "hierarchyLinks",
    ])
      result[kind]!.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    result.space = (await db.prepare("SELECT * FROM spaces WHERE id=?").all(id)) as Row[];
    result.lifecycle = (await db.prepare("SELECT * FROM space_lifecycle WHERE space_id=?").all(id)) as Row[];
    return result;
  }
  async function inventory(id: string): Promise<SpaceLifecycleInventory> {
    const data = await rows(id),
      space = data.space![0]!;
    const count = async (sql: string) => Number(((await db.prepare(sql).get(id)) as { n: number }).n);
    const liveTickets = await count(
      "SELECT count(*) AS n FROM tickets t WHERE t.space_id=? AND NOT EXISTS(SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id)",
    );
    const broken = await count(`SELECT count(*) AS n FROM ticket_redirects r JOIN tickets s ON s.id=r.source_id
      LEFT JOIN tickets target ON target.id=r.target_id WHERE s.space_id=? AND
      (target.id IS NULL OR target.space_id=s.space_id OR target.deleted_at IS NOT NULL OR
       EXISTS(SELECT 1 FROM ticket_redirects next WHERE next.source_id=target.id) OR
       EXISTS(SELECT 1 FROM space_lifecycle l WHERE l.space_id=target.space_id AND l.deleted_at IS NOT NULL))`);
    const activeChildren = await count(
      `SELECT count(*) AS n FROM ticket_parents p JOIN tickets source ON source.id=p.parent_id WHERE source.space_id=?`,
    );
    const deps = Object.entries(categories).map(([kind]) => ({
      kind,
      count: data[kind]!.length,
      resolution: "retain_inactive" as const,
    }));
    for (const kind of [
      "boardPins",
      "sharedFilters",
      "savedFilterPins",
      "hierarchyViews",
      "personalViews",
      "sprints",
      "historyEntries",
      "comments",
      "attachments",
      "peopleAssignments",
      "visibilityRules",
      "legacyAliases",
      "sourceLinks",
      "documentReferences",
      "externalLinks",
      "ticketLinks",
      "hierarchyLinks",
    ])
      deps.push({ kind, count: data[kind]!.length, resolution: "retain_inactive" });
    const externalFilters =
      (await count(
        `SELECT count(*) AS n FROM board_saved_filters a JOIN saved_filters f ON f.id=a.filter_id JOIN boards dest ON dest.id=a.board_id
        WHERE f.space_id=? AND (dest.space_id IS NULL OR dest.space_id<>f.space_id)
        AND NOT EXISTS(SELECT 1 FROM space_lifecycle l WHERE l.space_id=dest.space_id AND l.deleted_at IS NOT NULL)`,
      )) +
      (await count(
        `SELECT count(*) AS n FROM board_filter_attachments a JOIN board_filter_catalog c ON c.id=a.filter_id JOIN boards origin ON origin.id=c.origin_board_id JOIN boards dest ON dest.id=a.board_id WHERE origin.space_id=? AND (dest.space_id IS NULL OR dest.space_id<>origin.space_id) AND NOT EXISTS(SELECT 1 FROM space_lifecycle l WHERE l.space_id=dest.space_id AND l.deleted_at IS NOT NULL)`,
      ));
    return {
      space: { id, name: String(space.name), slug: String(space.slug) },
      state: data.lifecycle![0]?.deleted_at != null ? "deleted" : "active",
      version: Number(data.lifecycle![0]?.version ?? 0),
      tickets: data.tickets!.length,
      liveTickets,
      closedTickets: await count(
        "SELECT count(*) AS n FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id WHERE t.space_id=? AND s.category='done'",
      ),
      archivedTickets: await count("SELECT count(*) AS n FROM tickets WHERE space_id=? AND archived_at IS NOT NULL"),
      trashedTickets: await count("SELECT count(*) AS n FROM tickets WHERE space_id=? AND deleted_at IS NOT NULL"),
      redirects: data.redirects!.length,
      dependencies: deps.filter((d) => d.count > 0),
      enabledAutomations: [...data.automationRules!, ...data.schedules!].filter((r) => r.enabled === 1).length,
      blockers: [
        ...(externalFilters
          ? [
              {
                code: "shared_filters_in_use",
                count: externalFilters,
                remedy:
                  "Detach or explicitly replace shared filters on other active boards before deleting their origin space. Existing boards and tickets must remain usable.",
              },
            ]
          : []),
        ...(liveTickets
          ? [
              {
                code: "tickets_remaining",
                count: liveTickets,
                remedy:
                  "Transfer or restore every remaining issue, including closed, archived and trashed issues, using the reviewed package.",
              },
            ]
          : []),
        ...(broken
          ? [
              {
                code: "redirect_target_unresolved",
                count: broken,
                remedy:
                  "Restore or consolidate redirect survivors; every old key must resolve directly to an active space with current access checks.",
              },
            ]
          : []),
        ...(activeChildren
          ? [
              {
                code: "hierarchy_remaining",
                count: activeChildren,
                remedy: "Move retained parent relationships to the survivor using the reviewed merge/transfer package.",
              },
            ]
          : []),
      ],
      externalBacklinksChecked: false,
      remoteDocumentsChecked: false,
      referenceCoverage: "registered_local_links_only",
      physicalDeletion: false,
      retainedIdentity: true,
    };
  }
  async function proof(id: string) {
    return digest({ rows: await rows(id), security: await securityDigest(db) });
  }
  async function lock(id: string) {
    if (isPostgresDatabase(db)) {
      // Same row is acquired by storage write guards, closing the precheck/write race.
      await db.prepare("SELECT id FROM spaces WHERE id=? FOR UPDATE").get(id);
    }
  }
  function validate(review: SpaceLifecycleReview, inv: SpaceLifecycleInventory) {
    if (!review.reason?.trim() || review.reason.length > 2000)
      throw new AppError(400, "validation_failed", "A reason is required");
    if ((review.kind === "delete") !== (inv.state === "active"))
      throw conflict("Space lifecycle changed; review it again");
    if (inv.blockers.length) throw conflict(inv.blockers.map((b) => `${b.code}: ${b.count}. ${b.remedy}`).join("\n"));
    if (!review.acknowledgeExternalReferences)
      throw new AppError(
        400,
        "validation_failed",
        "Acknowledge that external references are retained, not remotely verified or deleted",
      );
    const keys = Object.keys(review.dispositions ?? {});
    if (
      keys.length !== inv.dependencies.length ||
      inv.dependencies.some((d) => review.dispositions[d.kind] !== "retain_inactive") ||
      keys.some((k) => !inv.dependencies.some((d) => d.kind === k))
    )
      throw conflict(
        "Explicitly retain every listed dependency category; unknown or unresolved dependencies block the operation",
      );
    if (review.kind === "restore" && inv.enabledAutomations > 0 && review.resumeAutomations !== true)
      throw conflict(
        "Restoration would resume enabled automations. Explicitly acknowledge this before confirming recovery",
      );
  }
  async function planRow(viewer: UserRow, id: string) {
    const plan = (await db
      .prepare("SELECT * FROM space_lifecycle_plans WHERE id=? AND actor_id=?")
      .get(id, viewer.id)) as PlanRow | undefined;
    if (!plan) throw new AppError(404, "not_found", "Plan not found");
    return plan;
  }
  return {
    async inventory(viewer: UserRow, id: string) {
      await admin(viewer, id);
      return inventory(id);
    },
    async list(viewer: UserRow) {
      viewer = await currentActor(db, viewer);
      const rows = (await db
        .prepare("SELECT space_id FROM space_lifecycle WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC")
        .all()) as { space_id: string }[];
      const items: SpaceLifecycleInventory[] = [];
      for (const row of rows) {
        try {
          await admin(viewer, row.space_id);
          items.push(await inventory(row.space_id));
        } catch (e) {
          if (!(e instanceof AppError && [403, 404].includes(e.status))) throw e;
        }
      }
      return { items };
    },
    async preview(viewer: UserRow, id: string, review: SpaceLifecycleReview): Promise<SpaceLifecyclePlan> {
      return db.transaction(async () => {
        await lock(id);
        const authorized = await admin(viewer, id);
        viewer = authorized.viewer;
        const inv = await inventory(id);
        validate(review, inv);
        const planId = randomUUID(),
          now = Date.now(),
          expires = now + 3600000;
        await db
          .prepare(
            "INSERT INTO space_lifecycle_plans(id,actor_id,space_id,kind,state,payload,proof,created_at,expires_at) VALUES(?,?,?,?,'planned',?,?,?,?)",
          )
          .run(planId, viewer.id, id, review.kind, JSON.stringify(review), await proof(id), now, expires);
        return {
          id: planId,
          kind: review.kind,
          inventory: inv,
          expiresAt: new Date(expires).toISOString(),
          expectedName: inv.space.name,
          expectedCount: inv.tickets,
        };
      })();
    },
    async cancel(viewer: UserRow, id: string) {
      return db.transaction(async () => {
        let plan = await planRow(viewer, id);
        await lock(plan.space_id);
        await admin(viewer, plan.space_id);
        plan = await planRow(viewer, id);
        if (plan.state !== "planned") throw conflict("Only an unapplied plan can be cancelled");
        await db.prepare("UPDATE space_lifecycle_plans SET state='cancelled' WHERE id=? AND state='planned'").run(id);
        return { id, state: "cancelled" };
      })();
    },
    async confirm(viewer: UserRow, id: string, name: string, count: number) {
      return db.transaction(async () => {
        let plan = await planRow(viewer, id);
        await lock(plan.space_id);
        viewer = (await admin(viewer, plan.space_id)).viewer;
        plan = await planRow(viewer, id);
        if (plan.state === "applied") return { id, state: (await inventory(plan.space_id)).state, replayed: true };
        if (plan.state !== "planned" || plan.expires_at < Date.now())
          throw conflict("Plan is cancelled or expired; inspect dependencies again");
        const inv = await inventory(plan.space_id),
          review = JSON.parse(plan.payload) as SpaceLifecycleReview;
        if (name !== inv.space.name || count !== inv.tickets)
          throw new AppError(400, "validation_failed", "Confirm the exact current space name and issue count");
        validate(review, inv);
        if (plan.proof !== (await proof(plan.space_id)))
          throw conflict("Space, dependencies, references or access changed after preview; inspect again");
        const now = Date.now(),
          deleted = plan.kind === "delete";
        await db
          .prepare(
            `INSERT INTO space_lifecycle(space_id,deleted_at,deleted_by,reason,version,dependencies) VALUES(?,?,?,?,1,?)
         ON CONFLICT(space_id) DO UPDATE SET deleted_at=excluded.deleted_at,deleted_by=excluded.deleted_by,reason=excluded.reason,version=space_lifecycle.version+1,dependencies=excluded.dependencies`,
          )
          .run(
            plan.space_id,
            deleted ? now : null,
            deleted ? viewer.id : null,
            review.reason.trim(),
            JSON.stringify(inv.dependencies),
          );
        await db
          .prepare(
            "INSERT INTO space_lifecycle_events(id,space_id,plan_id,actor_id,at,action,detail) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            randomUUID(),
            plan.space_id,
            id,
            viewer.id,
            now,
            plan.kind,
            JSON.stringify({
              name,
              reason: review.reason,
              inventory: inv,
              dispositions: review.dispositions,
              resumeAutomations: review.resumeAutomations === true,
              physicalDeletion: false,
            }),
          );
        await db.prepare("UPDATE space_lifecycle_plans SET state='applied' WHERE id=? AND state='planned'").run(id);
        await recordSecurityEvent(db, viewer, `space.${plan.kind}`, {
          spaceId: plan.space_id,
          planId: id,
          physicalDeletion: false,
        });
        return { id, state: deleted ? "deleted" : "active", replayed: false };
      })();
    },
    async history(viewer: UserRow, id: string) {
      await admin(viewer, id);
      const rows = (await db
        .prepare(
          "SELECT e.id,e.plan_id,e.actor_id,u.name AS actor_name,e.at,e.action,e.detail FROM space_lifecycle_events e JOIN users u ON u.id=e.actor_id WHERE e.space_id=? ORDER BY e.at,e.id",
        )
        .all(id)) as {
        id: string;
        plan_id: string;
        actor_id: string;
        actor_name: string;
        at: number;
        action: string;
        detail: string;
      }[];
      return {
        items: rows.map((row) => ({
          id: row.id,
          planId: row.plan_id,
          actorId: row.actor_id,
          actorName: row.actor_name,
          at: row.at,
          action: row.action,
          reason: (JSON.parse(row.detail) as { reason: string }).reason,
          retainedIdentity: true,
          physicalDeletion: false,
        })),
      };
    },
  };
}
