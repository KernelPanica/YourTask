import { jsonExtract } from "../db/product-sql.js";
import { reviewForWorkflow, workflowTypeBindings } from "./workflow-bindings.js";
import {
  writeDescriptionSection,
  type ChecklistItem,
  type FieldValue,
  type ParentTrace,
  type PersonRef,
  type RelatedTicket,
  type Right,
  type ScaledRange,
  type StatusCategory,
  type Ticket,
  type TicketLink,
  type TicketPermissions,
  type TicketSummary,
  type Visibility,
  type VisibilityAllowEntry,
} from "@yourtask/contracts";
import type { accessService } from "../access/service.js";
import { type TicketAccess, type ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { mapSeries } from "../db/series.js";
import { documentBindings } from "../attachments/purposes.js";
import { toPersonRef, type PersonRefRow } from "../directory/common.js";
import { json, placeholders } from "../ticket-types/common.js";
import { ABSENCE_REASON, canReadAbsenceReason, isAbsenceType } from "./absence.js";
import type { numberingService } from "./numbering.js";
import { sharedTeams } from "./shared-meta.js";
import type { treeStore } from "./tree.js";

import { projectFeatureOwner } from "./feature-owner.js";
import { progressOf, type SummaryRow, type TicketRow } from "./ticket-row.js";

type Role = "assignee" | "customer" | "tester" | "watcher";

/** Viewer-aware ticket projections, relationships and summaries. */
export function ticketReadService(
  db: Database,
  access: ReturnType<typeof accessService>,
  tree: ReturnType<typeof treeStore>,
  numbering: ReturnType<typeof numberingService>,
  archiveDenied: (acc: TicketAccess) => string | undefined,
) {
  async function people(ids: string[], assigneesOnly = false) {
    if (ids.length === 0) return new Map<string, { role: Role; person: PersonRef }[]>();
    const rows = (await db
      .prepare(
        `SELECT p.ticket_id AS "ticketId", p.role, u.id, u.name, u.email, u.deactivated_at IS NOT NULL AS deactivated
         FROM ticket_people p JOIN users u ON u.id = p.user_id WHERE p.ticket_id IN (${placeholders(ids)})
         ${assigneesOnly ? "AND p.role = 'assignee'" : ""}
         ORDER BY p.position, lower(u.name)`,
      )
      .all(...ids)) as (PersonRefRow & { ticketId: string; role: Role })[];
    const map = new Map<string, { role: Role; person: PersonRef }[]>();
    for (const item of rows) {
      const entries = map.get(item.ticketId) ?? [];
      entries.push({ role: item.role, person: toPersonRef(item) });
      map.set(item.ticketId, entries);
    }
    return map;
  }

  async function personRef(id: string | null) {
    if (!id) return null;
    const found = (await db
      .prepare("SELECT id, name, email, deactivated_at IS NOT NULL AS deactivated FROM users WHERE id = ?")
      .get(id)) as PersonRefRow | undefined;
    return found ? toPersonRef(found) : null;
  }

  const NO_PERMISSIONS: TicketPermissions = {
    bulk: false,
    comment: false,
    attach: false,
    archive: false,
    edit: false,
    status: false,
    assign: false,
    dates: false,
    move: false,
    trash: false,
    visibility: false,
    create: false,
    export: false,
  };

  /** Тикет как он есть — для журнала и внутренних проверок, без учёта зрителя. */
  async function snapshot(item: TicketRow, creator?: UserRow): Promise<Ticket> {
    const author =
      creator && item.created_by === creator.id
        ? toPersonRef({ ...creator, deactivated: creator.deactivatedAt !== null })
        : await personRef(item.created_by);
    const roles = (await people([item.id])).get(item.id) ?? [];
    const of = (role: Role) => roles.filter((entry) => entry.role === role).map((entry) => entry.person);
    return {
      id: item.id,
      key: item.key,
      number: item.number,
      spaceId: item.space_id,
      typeId: item.type_id,
      statusId: item.status_id,
      outcome: item.outcome,
      title: item.title,
      description: item.description,
      checklist: json<ChecklistItem[]>(item.checklist, []),
      values: json<Record<string, FieldValue>>(item.field_values, {}),
      priority: item.priority,
      tags: json<string[]>(item.tags, []),
      startDate: item.start_date,
      endDate: item.end_date,
      blocked: item.blocked === 1,
      blockedReason: item.blocked_reason,
      cancelReason: item.cancel_reason,
      archived:
        item.archived_at === null || item.archive_reason === null
          ? null
          : { reason: item.archive_reason, at: new Date(item.archived_at).toISOString() },
      historyIncomplete: item.history_incomplete === 1,
      importedEstimateReview: item.imported_estimate_review === 1,
      importedSize: item.imported_size,
      roadmapGroup: item.roadmap_group,
      legacyNumber:
        [
          ...new Set(
            [
              item.legacy_number,
              ...(
                (await db
                  .prepare(
                    "SELECT t.legacy_number FROM ticket_redirects r JOIN tickets t ON t.id = r.source_id WHERE r.target_id = ? ORDER BY t.number",
                  )
                  .all(item.id)) as { legacy_number: string | null }[]
              ).map((r) => r.legacy_number),
            ].filter((n): n is string => Boolean(n)),
          ),
        ].join(", ") || null,
      reviewPolicy: item.review_policy ?? "any",
      descriptionSections: json<Record<string, string>>(item.description_sections, {}),
      people: {
        customers: of("customer"),
        reviewers: of("tester"),
        assignees: of("assignee"),
        customer: of("customer")[0] ?? null,
        tester: of("tester")[0] ?? null,
        watchers: of("watcher"),
      },
      version: item.version,
      createdBy: author,
      updatedBy: item.updated_by === item.created_by ? author : await personRef(item.updated_by),
      createdAt: new Date(item.created_at).toISOString(),
      updatedAt: new Date(item.updated_at).toISOString(),
      visibility: { own: item.visibility, effective: item.visibility ?? "open", inheritedFrom: null, allow: [] },
      numbers: [],
      permissions: NO_PERMISSIONS,
      masked: [],
      relations: { parents: [], children: [], coverage: 0, links: [], traces: [] },
      rollup: {
        progress: progressOf(item),
        startDate: item.rollup_start,
        endDate: item.rollup_end,
        datesDiffer: false,
        estimates: json<Record<string, ScaledRange>>(item.rollup_estimates, {}),
        closeSuggested: item.close_suggested === 1,
      },
    };
  }

  async function coverage(ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const result = new Map<string, number>();
    for (let index = 0; index < ids.length; index += 500) {
      const chunk = ids.slice(index, index + 500);
      for (const row of (await db
        .prepare(
          `SELECT c.descendant_id AS id, count(*) AS n FROM ticket_closure c
           JOIN tickets a ON a.id = c.ancestor_id JOIN tickets child ON child.id=c.descendant_id JOIN workflow_type_bindings wb ON wb.type_id=child.type_id
           WHERE c.depth > 0 AND a.type_id = ${jsonExtract(db)}(wb.config_json, '$.goalTypeId') AND c.descendant_id IN (${placeholders(chunk)}) GROUP BY c.descendant_id`,
        )
        .all(...chunk)) as { id: string; n: number }[]) {
        result.set(row.id, row.n);
      }
    }
    return result;
  }

  /** Связанные тикеты глазами зрителя: недоступный — без ключа и названия (R-2.17). */
  async function related(
    viewer: UserRow,
    ids: readonly string[],
    ctx: ViewerContext,
    inChecklist = new Set<string>(),
    numberFor: (id: string) => string | undefined = () => undefined,
  ) {
    if (ids.length === 0) return [];
    const accs = await access.evaluateMany(viewer, ids, ctx);
    const rows = new Map(
      (
        (await db
          .prepare(
            `SELECT t.*, s.name AS status_name, s.category, sp.name AS space_name FROM tickets t
             JOIN scheme_statuses s ON s.id = t.status_id JOIN spaces sp ON sp.id = t.space_id
             WHERE t.id IN (${placeholders([...ids])})`,
          )
          .all(...ids)) as (TicketRow & { status_name: string; category: StatusCategory; space_name: string })[]
      ).map((row) => [row.id, row]),
    );
    const roles = await people([...ids]);
    return ids.map((id): RelatedTicket => {
      const row = rows.get(id);
      const acc = accs.get(id);
      if (!row || !acc || acc.level === "none" || (row.is_test === 1 && !viewer.isTest)) return { available: false };
      const full = acc.level === "full";
      return {
        available: true,
        key: row.key,
        title: row.title,
        typeId: row.type_id,
        spaceId: row.space_id,
        spaceName: row.space_name,
        statusName: full ? row.status_name : "",
        category: full ? row.category : "queue",
        outcome: full ? row.outcome : null,
        assignees: full
          ? (roles.get(id) ?? []).filter((entry) => entry.role === "assignee").map((entry) => entry.person)
          : [],
        progress: progressOf(row),
        titleOnly: !full,
        ...(inChecklist.has(row.key) ? { inChecklist: true } : {}),
        ...(numberFor(id) ? { number: numberFor(id) as string } : {}),
      };
    });
  }

  async function visibilityOf(viewer: UserRow, item: TicketRow, ctx: ViewerContext) {
    const allow = (await db
      .prepare(
        `SELECT a.subject_kind AS kind, a.subject_id AS id,
             coalesce(u.name, ft.name, g.name, a.subject_id) AS name
           FROM ticket_visibility_allow a
           LEFT JOIN users u ON a.subject_kind = 'person' AND u.id = a.subject_id
           LEFT JOIN feature_teams ft ON a.subject_kind = 'team' AND ft.id = a.subject_id
           LEFT JOIN guilds g ON a.subject_kind = 'guild' AND g.id = a.subject_id
           WHERE a.ticket_id = ? ORDER BY lower(coalesce(u.name, ft.name, g.name, a.subject_id))`,
      )
      .all(item.id)) as VisibilityAllowEntry[];
    let effective: Visibility = item.visibility ?? "open";
    let inheritedFrom: string | null = null;
    if (!item.visibility) {
      const source = (await db
        .prepare(
          `SELECT s.id, s.key, s.visibility FROM ticket_restrictions r JOIN tickets s ON s.id = r.source_id
           WHERE r.ticket_id = ? ORDER BY s.visibility = 'hidden' DESC LIMIT 1`,
        )
        .get(item.id)) as { id: string; key: string; visibility: Visibility } | undefined;
      if (source) {
        // У потомка «только заголовок» предка значит «скрыт» для посторонних (R-2.20).
        effective = "hidden";
        inheritedFrom = (await access.evaluate(viewer, source.id, ctx)).level === "full" ? source.key : null;
      }
    }
    return { own: item.visibility, effective, inheritedFrom, allow };
  }

  /**
   * Связи R-2.13 тикета глазами зрителя (YT-12): подпись своей стороны («блокирует» / «заблокирован»),
   * недоступный тикет — без ключа и названия (R-2.17).
   */
  async function linksFor(viewer: UserRow, ticketId: string, ctx: ViewerContext): Promise<TicketLink[]> {
    const rows = (await db
      .prepare(
        `SELECT l.id, l.from_id, l.to_id, t.id AS type_id, t.key, t.name, t.inverse_name, t.symmetric
         FROM ticket_links l JOIN link_types t ON t.id = l.type_id WHERE l.from_id = ? OR l.to_id = ? ORDER BY l.created_at`,
      )
      .all(ticketId, ticketId)) as {
      id: string;
      from_id: string;
      to_id: string;
      type_id: string;
      key: string;
      name: string;
      inverse_name: string;
      symmetric: number;
    }[];
    if (!rows.length) return [];
    const others = await related(
      viewer,
      rows.map((row) => (row.from_id === ticketId ? row.to_id : row.from_id)),
      ctx,
    );
    return rows.map((row, index) => {
      const direction = row.from_id === ticketId ? "out" : "in";
      return {
        id: row.id,
        typeId: row.type_id,
        typeKey: row.key,
        direction,
        label: direction === "out" || row.symmetric === 1 ? row.name : row.inverse_name,
        ticket: others[index] ?? { available: false },
      };
    });
  }

  /**
   * Следы удалённых родителей (R-2.8): ключ и название сохранены в самом следе и видны даже после очистки.
   * Показываем доступные зрителю следы, пока ребёнок не привязан заново.
   */
  async function tracesFor(viewer: UserRow, ticketId: string, ctx: ViewerContext): Promise<ParentTrace[]> {
    const rows = (await db
      .prepare(
        `SELECT tr.id, tr.parent_id, tr.parent_key, tr.parent_title, tr.created_at, tr.created_by, p.purged_at,
           p.is_test AS parent_is_test,
           (SELECT count(*) FROM parent_traces o JOIN tickets c ON c.id = o.child_id
             WHERE o.parent_id = tr.parent_id AND o.child_id <> tr.child_id AND o.relinked_at IS NULL
               AND c.deleted_at IS NULL) AS others
         FROM parent_traces tr JOIN tickets p ON p.id = tr.parent_id
         WHERE tr.child_id = ? AND tr.relinked_at IS NULL AND p.deleted_at IS NOT NULL ORDER BY tr.created_at`,
      )
      .all(ticketId)) as {
      id: string;
      parent_id: string;
      parent_key: string;
      parent_title: string;
      created_at: number;
      created_by: string | null;
      purged_at: number | null;
      parent_is_test: number;
      others: number;
    }[];
    const parentAccess = await access.evaluateMany(
      viewer,
      rows.map((row) => row.parent_id),
      ctx,
    );
    return await mapSeries(
      rows.filter(
        (row) =>
          (parentAccess.get(row.parent_id)?.level ?? "none") !== "none" && (row.parent_is_test !== 1 || viewer.isTest),
      ),
      async (row) => ({
        id: row.id,
        parentKey: row.parent_key,
        parentTitle: row.parent_title,
        parentState: row.purged_at === null ? "trash" : "purged",
        removedAt: new Date(row.created_at).toISOString(),
        removedBy: await personRef(row.created_by),
        others: row.others,
      }),
    );
  }

  /** Тикет глазами зрителя: маска полей, права для кнопок, связи, свёртки. */
  async function hydrate(
    viewer: UserRow,
    item: TicketRow,
    acc?: TicketAccess,
    provided?: ViewerContext,
  ): Promise<Ticket> {
    const ctx = provided ?? (await access.context(viewer));
    const rights = acc ?? (await access.evaluate(viewer, item.id, ctx));
    const ticket = await snapshot(item);
    const childIds = await tree.children(item.id);
    if (!ticket.values.team) {
      const manualTeams = Array.isArray(ticket.values.involvedTeams)
        ? ticket.values.involvedTeams.filter((id) => typeof id === "string")
        : [];
      // A leaf without explicit teams cannot project any shared teams. Avoid another
      // row read, child scan and permission context when there is nothing to expose.
      ticket.values.involvedTeams =
        childIds.length || manualTeams.length ? (await sharedTeams(db, viewer, item.id)).map(({ id }) => id) : [];
    }
    const masked = await access.maskedFields(rights.profiles);
    if (isAbsenceType(item.type_id) && !(await canReadAbsenceReason(db, viewer, item.id, rights.rights)))
      masked.add(ABSENCE_REASON);
    ticket.masked = [...masked];
    const bindings = await documentBindings(db, item.id, item.type_id);
    for (const key of masked) delete bindings[key];
    if (Object.keys(bindings).length) ticket.documentBindings = bindings;
    const spaceRights = await access.spaceRights(viewer, item.space_id, ctx);
    const can = (right: Right) => rights.rights.has(right);
    const managedBug = Boolean(
      await db.prepare("SELECT 1 FROM ticket_rework WHERE ticket_id=? AND feature_id IS NOT NULL").get(ticket.id),
    );
    ticket.permissions = {
      bulk: can("bulk"),
      comment: can("comment"),
      attach: can("attach"),
      archive: archiveDenied(rights) === undefined,
      edit: can("edit"),
      editTeam: Boolean(rights.editTeam && !masked.has("team")),
      ...(!rights.editTeam && !masked.has("team") && rights.firstTeam ? { firstTeam: rights.firstTeam } : {}),
      status: item.archived_at === null && can("status"),
      closeWithoutCompletion:
        item.archived_at === null &&
        item.outcome === null &&
        !managedBug &&
        can("status") &&
        can("close_without_completion"),
      assign: can("assign"),
      dates: can("dates"),
      move: can("move"),
      trash: can("trash"),
      visibility: can("visibility"),
      create: spaceRights.has("create"),
      export: can("export"),
      frozen: can("frozen"),
    };
    // Resolve against the stored team and stream before applying the viewer's field mask.
    const workflow = await workflowTypeBindings(db, ticket.typeId);
    await projectFeatureOwner(db, ticket, personRef, workflow.config);
    ticket.reworkAvailable = workflow.config.feature || managedBug;
    const { key: reviewKey, state } = await reviewForWorkflow(db, ticket, workflow.config);
    if (reviewKey && !masked.has(reviewKey) && !masked.has("values") && !masked.has(`values.${reviewKey}`))
      ticket.workflowReview = state;
    for (const key of masked) {
      delete ticket.values[key];
      const heading = ticket.descriptionSections?.[key];
      if (heading) {
        ticket.description = writeDescriptionSection(ticket.description, heading, "");
        delete ticket.descriptionSections![key];
      }
    }
    ticket.visibility = await visibilityOf(viewer, item, ctx);
    const checklistChildren = new Set(ticket.checklist.map((entry) => entry.childKey).filter(Boolean) as string[]);
    // Номера в потоке (R-2.9): свои по путям и номера на каждой связи.
    const parentIds = await tree.parents(item.id);
    const numbers = await numbering.numbers([item.id, ...childIds]);
    const own = numbers.get(item.id) ?? [];
    const parents = await related(viewer, parentIds, ctx, new Set(), (parentId) =>
      own
        .filter((entry) => entry.parentId === parentId)
        .map((entry) => entry.number)
        .join(", "),
    );
    // The relationship projection already checked these exact parents with this
    // context. Reuse its permitted keys rather than evaluating every parent twice.
    const keys = new Map(
      parentIds.map((id, index) => {
        const parent = parents[index];
        return [id, parent?.available ? parent.key : null];
      }),
    );
    ticket.numbers = own.map((entry) => ({
      number: entry.number,
      parentKey: entry.parentId ? (keys.get(entry.parentId) ?? null) : null,
    }));
    ticket.relations = {
      parents,
      children: await related(viewer, childIds, ctx, checklistChildren, (childId) =>
        (numbers.get(childId) ?? [])
          .filter((entry) => entry.parentId === item.id)
          .map((entry) => entry.number)
          .join(", "),
      ),
      coverage: (await coverage([item.id])).get(item.id) ?? 0,
      links: await linksFor(viewer, item.id, ctx),
      traces: await tracesFor(viewer, item.id, ctx),
    };
    for (const key of masked) delete ticket.rollup.estimates[key];
    const differ = (manual: string | null, rolled: string | null) => Boolean(manual && rolled && manual !== rolled);
    ticket.rollup.datesDiffer = differ(item.start_date, item.rollup_start) || differ(item.end_date, item.rollup_end);
    return ticket;
  }

  async function summaries(
    viewer: UserRow,
    visible: readonly SummaryRow[],
    accs: Map<string, TicketAccess>,
  ): Promise<TicketSummary[]> {
    const roles = await people(
      visible.filter((item) => accs.get(item.id)?.level === "full").map((item) => item.id),
      true,
    );
    const statusRows = visible.length
      ? ((await db.prepare("SELECT id,name FROM scheme_statuses").all()) as { id: string; name: string }[])
      : [];
    const statusNames = new Map(statusRows.map((row) => [row.id, row.name]));
    const reach = await coverage(visible.map((item) => item.id));
    const flow = await numbering.numbers(visible.map((item) => item.id));
    const maskedByTicket = new Map<string, Set<string>>();
    const masksByProfiles = new Map<string, Set<string>>();
    for (const item of visible) {
      const rights = accs.get(item.id);
      if (rights?.level !== "full") continue;
      const key = [...rights.profiles].sort().join(",");
      let cached = masksByProfiles.get(key);
      if (!cached) {
        cached = await access.maskedFields(rights.profiles);
        masksByProfiles.set(key, cached);
      }
      const masked = new Set(cached);
      if (isAbsenceType(item.type_id) && !(await canReadAbsenceReason(db, viewer, item.id, rights.rights)))
        masked.add(ABSENCE_REASON);
      maskedByTicket.set(item.id, masked);
    }
    return visible.map((item): TicketSummary => {
      const full = accs.get(item.id)?.level === "full";
      const masked = maskedByTicket.get(item.id) ?? new Set<string>();
      const values = full ? json<Record<string, FieldValue>>(item.field_values, {}) : {};
      for (const key of masked) delete values[key];
      return {
        values,
        masked: full ? [...masked] : [],
        startDate: full ? item.start_date : null,
        endDate: full ? item.end_date : null,
        id: item.id,
        key: item.key,
        title: item.title,
        typeId: item.type_id,
        statusId: full ? item.status_id : "",
        statusName: full ? (statusNames.get(item.status_id) ?? "") : "",
        permissions: Object.fromEntries(
          ["edit", "assign", "dates", "status", "bulk"].map((right) => [
            right,
            full && Boolean(accs.get(item.id)?.rights.has(right as Right)),
          ]),
        ) as NonNullable<TicketSummary["permissions"]>,
        outcome: full ? item.outcome : null,
        priority: full ? item.priority : "normal",
        assignees: full ? (roles.get(item.id) ?? []).map((entry) => entry.person) : [],
        blocked: full && item.blocked === 1,
        archived: item.archived_at !== null,
        updatedAt: new Date(item.updated_at).toISOString(),
        titleOnly: !full,
        progress: progressOf(item),
        coverage: reach.get(item.id) ?? 0,
        numbers: (flow.get(item.id) ?? []).map((entry) => entry.number),
      };
    });
  }

  return { people, personRef, snapshot, coverage, related, visibilityOf, linksFor, tracesFor, hydrate, summaries };
}
