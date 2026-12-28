import { requireActiveSpace } from "./lifecycle-state.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

/** Local references only: remote Wiki ACLs and third-party backlinks cannot be enumerated here. */
export async function spaceDeletionInventory(db: Database, spaceId: string) {
  return await db.transaction(async () => {
    const count = async (sql: string, ...args: string[]) =>
      Number(((await db.prepare(sql).get(...args)) as { n: number }).n);
    const tickets = "SELECT id FROM tickets WHERE space_id = ?";
    return {
      spaceId,
      generatedAt: new Date().toISOString(),
      tickets: await count(`SELECT count(*) AS n FROM tickets WHERE space_id = ?`, spaceId),
      archivedTickets: await count(
        `SELECT count(*) AS n FROM tickets WHERE space_id = ? AND archived_at IS NOT NULL`,
        spaceId,
      ),
      trashedTickets: await count(
        `SELECT count(*) AS n FROM tickets WHERE space_id = ? AND deleted_at IS NOT NULL`,
        spaceId,
      ),
      boards: await count("SELECT count(*) AS n FROM boards WHERE space_id = ?", spaceId),
      filters: await count("SELECT count(*) AS n FROM saved_filters WHERE space_id = ?", spaceId),
      milestones: await count("SELECT count(*) AS n FROM space_milestones WHERE space_id = ?", spaceId),
      statusSchemes: await count("SELECT count(*) AS n FROM status_schemes WHERE space_id = ?", spaceId),
      boardTemplates: await count("SELECT count(*) AS n FROM board_templates WHERE space_id = ?", spaceId),
      automationRules: await count("SELECT count(*) AS n FROM automation_rules WHERE space_id = ?", spaceId),
      links: await count(
        `SELECT count(*) AS n FROM ticket_links WHERE from_id IN (${tickets}) OR to_id IN (${tickets})`,
        spaceId,
        spaceId,
      ),
      hierarchyLinks: await count(
        `SELECT count(*) AS n FROM ticket_parents WHERE parent_id IN (${tickets}) OR child_id IN (${tickets})`,
        spaceId,
        spaceId,
      ),
      documentReferences: await count(
        `SELECT count(*) AS n FROM ticket_web_links WHERE ticket_id IN (${tickets}) AND kind = 'yourwiki'`,
        spaceId,
      ),
      externalLinks: await count(
        `SELECT count(*) AS n FROM ticket_web_links WHERE ticket_id IN (${tickets}) AND kind = 'web'`,
        spaceId,
      ),
      sourceLinks: await count(
        `SELECT count(*) AS n FROM ticket_source_links WHERE ticket_id IN (${tickets})`,
        spaceId,
      ),
      referenceCoverage: "registered_local_links_only" as const,
      pinnedLinks: await count(
        "SELECT count(*) AS n FROM pinned_links WHERE space_id = ? OR board_id IN (SELECT id FROM boards WHERE space_id = ?)",
        spaceId,
        spaceId,
      ),
      scopedGrants: await count("SELECT count(*) AS n FROM access_grants WHERE space_id = ?", spaceId),
      globalGrants: await count("SELECT count(*) AS n FROM access_grants WHERE space_id IS NULL"),
      visibilityRules: await count(
        `SELECT count(*) AS n FROM ticket_visibility_allow WHERE ticket_id IN (${tickets})`,
        spaceId,
      ),
      historyEntries: await count(`SELECT count(*) AS n FROM ticket_history WHERE ticket_id IN (${tickets})`, spaceId),
      comments: await count(`SELECT count(*) AS n FROM ticket_comments WHERE ticket_id IN (${tickets})`, spaceId),
      attachments: await count(`SELECT count(*) AS n FROM attachments WHERE ticket_id IN (${tickets})`, spaceId),
      peopleAssignments: await count(
        `SELECT count(*) AS n FROM ticket_people WHERE ticket_id IN (${tickets})`,
        spaceId,
      ),
      directPersonGrants: await count(
        "SELECT count(*) AS n FROM access_grants WHERE space_id = ? AND subject_kind = 'person'",
        spaceId,
      ),
      legacyAliases: await count(
        `SELECT count(*) AS n FROM import_ticket_aliases WHERE ticket_id IN (${tickets})`,
        spaceId,
      ),
      redirects: await count(
        `SELECT count(*) AS n FROM ticket_redirects WHERE source_id IN (${tickets}) OR target_id IN (${tickets})`,
        spaceId,
        spaceId,
      ),
      remoteDocumentsChecked: false,
      externalBacklinksChecked: false,
      deletionAllowed: false,
    };
  })();
}

/** Planning only. A successful response is never permission to merge or delete. */
export async function spaceConsolidationPreflight(db: Database, sourceId: string, targetId: string) {
  if (sourceId === targetId) throw new AppError(400, "validation_failed", "Source and target spaces must differ");
  return await db.transaction(async () => {
    for (const id of [sourceId, targetId]) {
      await requireActiveSpace(db, id);
      if (!(await db.prepare("SELECT id FROM spaces WHERE id = ?").get(id)))
        throw new AppError(404, "not_found", "Space not found");
    }
    const source = await spaceDeletionInventory(db, sourceId);
    const target = await spaceDeletionInventory(db, targetId);
    return {
      source,
      target,
      mergeAllowed: false,
      execution: { preview: "/api/v1/consolidation/preview", deletionReview: `/api/v1/spaces/${sourceId}/lifecycle` },
      deletionAllowed: false,
      blockers: [
        {
          code: "reviewed_package_required",
          message:
            "Use the reviewed atomic consolidation package, then separately resolve and retain source metadata before deletion.",
        },
        {
          code: "status_mapping_required",
          message: "Review source statuses, target schemes and workflow transitions.",
        },
        {
          code: "access_review_required",
          message: "Review memberships, grants, visibility and inherited restrictions without broadening access.",
        },
        {
          code: "local_references_review_required",
          message: "Review boards, saved and personal filters, templates, automation and pinned links.",
        },
        {
          code: "legacy_resolution_review_required",
          message: "Verify old keys, imported aliases and URLs resolve to their survivor with its ACL.",
        },
        {
          code: "external_review_required",
          message: "Wiki ACLs, remote documents and external backlinks have not been verified.",
        },
        {
          code: "preservation_review_required",
          message: "Verify history, comments, attachment files, assignments and links against a recoverable snapshot.",
        },
      ],
    };
  })();
}
