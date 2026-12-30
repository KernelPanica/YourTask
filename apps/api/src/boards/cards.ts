import {
  canTransition,
  type BoardCard,
  type BoardFilter,
  type BoardStatusOption,
  type BoardView,
  type TqlExpr,
} from "@yourtask/contracts";
import type { ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { LOAD_WIP } from "../wip/loads.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import { toPersonRef, type PersonRefRow } from "../directory/common.js";
import type { schemeService } from "../ticket-types/schemes.js";
import { isAbsenceType } from "../tickets/absence.js";
import { AGED_SQL } from "../tickets/aging.js";
import type { SearchBatch } from "../tickets/search-queue.js";
import { SUMMARY_COLUMNS, type SummaryRow, type TicketRow } from "../tickets/ticket-row.js";

import type { TicketService } from "../tickets/service.js";
import type { TqlService } from "../tickets/tql-service.js";
import { both, CARD_LIMIT, type BoardRow } from "./model.js";

export type BoardCardSelection = Pick<
  BoardView,
  "cards" | "schemes" | "hiddenDone" | "dimensions" | "laneHits" | "chipHits"
> & { overflow: number };
const DAY = 24 * 60 * 60 * 1000;

/** Access-aware card selection and request-local display projections. */
export function boardCards(
  db: Database,
  tickets: TicketService,
  tql: TqlService,
  schemes: ReturnType<typeof schemeService>,
) {
  const { access } = tickets;
  /** Свои измерения (R-2.14) — поля вида «измерение», кроме команды и стрима; значения — подписи справочника. */
  async function dimensionFields(teams: ReadonlyMap<string, string>, guilds: ReadonlyMap<string, string>) {
    const fields = (await db
      .prepare(
        `SELECT f.key, f.name, d.source FROM ticket_fields f JOIN dimensions d ON d.id = f.dimension_id
         WHERE f.kind = 'dimension' AND f.key NOT IN ('team', 'stream') ORDER BY lower(f.name)`,
      )
      .all()) as { key: string; name: string; source: "feature_teams" | "guilds" | null }[];
    const labels = new Map<string, string>();
    if (fields.length) {
      for (const item of (await db.prepare("SELECT id, label FROM dimension_options").all()) as {
        id: string;
        label: string;
      }[])
        labels.set(item.id, item.label);
      // Preserve the existing precedence for IDs shared across directories.
      for (const [id, name] of teams) labels.set(id, name);
      for (const [id, name] of guilds) labels.set(id, name);
    }
    return { fields, label: (id: string) => labels.get(id) ?? id };
  }

  /** Карточки доски: выборка TQL глазами зрителя, без «только заголовок» и без старых завершённых. */
  async function cards(
    viewer: UserRow,
    row: BoardRow,
    ctx: ViewerContext,
    refine: TqlExpr | null,
    batch?: SearchBatch,
  ): Promise<BoardCardSelection> {
    const base = await tql.parse(row.query);
    const where = both(base.where, refine);
    const doneBefore = (batch?.asOf ?? Date.now()) - row.done_days * DAY;
    const { ids, accs, total, hiddenDone } = await tql.match(
      viewer,
      { where, orderBy: base.orderBy },
      {
        ctx,
        fullOnly: true,
        batch,
        doneBefore,
        page: { offset: 0, limit: CARD_LIMIT },
      },
    );
    const full = ids.filter((id) => accs.get(id)?.level === "full");
    // All projections share this request's viewer context. Reuse the selection's
    // access facts for displayed endpoints; evaluate only additional endpoints.
    const endpointAccess = new Map(accs);
    async function accessFor(ticketIds: string[]) {
      const missing = [...new Set(ticketIds)].filter((id) => !endpointAccess.has(id));
      if (missing.length) {
        for (const [id, seen] of await access.evaluateMany(viewer, missing, ctx)) endpointAccess.set(id, seen);
      }
      return endpointAccess;
    }

    const empty = {
      cards: [] as BoardCard[],
      schemes: {},
      hiddenDone,
      overflow: total,
      dimensions: [],
      laneHits: {},
      chipHits: {},
    };
    if (!full.length) return empty;
    const shown = (await db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, t.version, t.tags, t.start_date, t.end_date, t.field_values,
                s.name AS status_name, s.category AS status_category, s.waiting AS status_waiting, CASE WHEN ${LOAD_WIP} THEN 1 ELSE 0 END AS counts_load, ${AGED_SQL} AS aged
         FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value JOIN scheme_statuses s ON s.id = t.status_id
         ORDER BY j.key`,
      )
      .all(Date.now(), JSON.stringify(full))) as (SummaryRow &
      Pick<TicketRow, "version" | "tags" | "start_date" | "end_date" | "field_values"> & {
        status_name: string;
        status_category: BoardStatusOption["category"];
        status_waiting: number;
        counts_load: number;
        aged: number | boolean;
      })[];
    const overflow = total - shown.length;
    const summaries = new Map((await tickets.summaries(viewer, shown, accs)).map((item) => [item.id, item]));
    const list = JSON.stringify(shown.map((item) => item.id));

    // Materialize the small endpoint set before projecting target metadata. This
    // avoids a parallel UNION of two expensive target joins on PostgreSQL.
    const linkRows = (await db
      .prepare(
        `WITH endpoints AS MATERIALIZED (
           SELECT l.from_id AS card_id, l.to_id AS target_id, l.type_id,
                  'out' AS direction, l.created_at AS link_created_at, l.id AS link_id
           FROM ${jsonEach(db)}(?) j JOIN ticket_links l ON l.from_id = j.value
           UNION ALL
           SELECT l.to_id, l.from_id, l.type_id, 'in', l.created_at, l.id
           FROM ${jsonEach(db)}(?) j JOIN ticket_links l ON l.to_id = j.value
         )
         SELECT e.card_id, target.id AS target_id, target.key, target.title,
                lt.key AS type_key,
                CASE WHEN e.direction = 'out' OR lt.symmetric = 1 THEN lt.name ELSE lt.inverse_name END AS label,
                e.direction, e.link_created_at, e.link_id
         FROM endpoints e JOIN tickets target ON target.id = e.target_id
         JOIN link_types lt ON lt.id = e.type_id
         WHERE target.deleted_at IS NULL
         ORDER BY e.link_created_at, e.link_id`,
      )
      .all(list, list)) as {
      card_id: string;
      target_id: string;
      key: string;
      title: string;
      type_key: string;
      label: string;
      direction: "in" | "out";
    }[];
    const linkAccess = await accessFor(linkRows.map((link) => link.target_id));
    const linksOf = new Map<string, NonNullable<BoardCard["links"]>>();
    for (const link of linkRows) {
      if (linkAccess.get(link.target_id)?.level !== "full") continue;
      const links = linksOf.get(link.card_id) ?? [];
      links.push({
        key: link.key,
        title: link.title,
        typeKey: link.type_key,
        direction: link.direction,
        label: link.label,
      });
      linksOf.set(link.card_id, links);
    }

    const teams = new Map(
      ((await db.prepare("SELECT id, name FROM feature_teams").all()) as { id: string; name: string }[]).map((item) => [
        item.id,
        item.name,
      ]),
    );
    const typeKeys = new Map(
      ((await db.prepare("SELECT id, key FROM ticket_types").all()) as { id: string; key: string }[]).map(
        ({ id, key }) => [id, key],
      ),
    );
    const guilds = new Map(
      ((await db.prepare("SELECT id, name FROM guilds").all()) as { id: string; name: string }[]).map((item) => [
        item.id,
        item.name,
      ]),
    );
    // Keep the small displayed-card ID set first; starting from the live-ticket deletion
    // index otherwise scans the whole space for these parent/child lookups.
    const parentRows = (await db
      .prepare(
        `SELECT p.child_id, p.parent_id FROM ${jsonEach(db)}(?) j
         CROSS JOIN ticket_parents p CROSS JOIN tickets t
         WHERE p.child_id = j.value AND t.id = p.parent_id AND t.deleted_at IS NULL ORDER BY p.created_at`,
      )
      .all(list)) as { child_id: string; parent_id: string }[];
    const parentIds = [...new Set(parentRows.map((item) => item.parent_id))];
    const parentAcc = await accessFor(parentIds);
    const parentInfo = new Map(
      (parentIds.length
        ? ((await db
            .prepare(`SELECT t.id, t.key, t.title FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.id = j.value`)
            .all(JSON.stringify(parentIds))) as { id: string; key: string; title: string }[])
        : []
      ).map((item) => [item.id, item]),
    );
    const parentsOf = new Map<string, BoardCard["parents"]>();
    for (const link of parentRows) {
      const info = parentInfo.get(link.parent_id);
      const seen = (parentAcc.get(link.parent_id)?.level ?? "none") !== "none";
      parentsOf.set(link.child_id, [
        ...(parentsOf.get(link.child_id) ?? []),
        {
          id: link.parent_id,
          ...(parentAcc.get(link.parent_id)?.level === "title" ? { titleOnly: true } : {}),
          key: seen ? (info?.key ?? null) : null,
          title: seen ? (info?.title ?? null) : null,
        },
      ]);
    }
    const ranks = new Map(
      (
        (await db.prepare("SELECT ticket_id, rank FROM board_ranks WHERE board_id = ?").all(row.id)) as {
          ticket_id: string;
          rank: number;
        }[]
      ).map((item) => [item.ticket_id, item.rank]),
    );

    const childRows = (await db
      .prepare(
        `SELECT p.parent_id, child.id, child.key, child.title, ${jsonExtract(db)}(child.field_values, '$.team') AS team_id,
        s.name AS status_name, s.category
       FROM ${jsonEach(db)}(?) j CROSS JOIN ticket_parents p
       CROSS JOIN tickets child CROSS JOIN scheme_statuses s
       WHERE p.parent_id = j.value AND child.id = p.child_id AND s.id = child.status_id
         AND child.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects redirect WHERE redirect.source_id = child.id)
       ORDER BY child.number`,
      )
      .all(list)) as {
      parent_id: string;
      id: string;
      key: string;
      title: string;
      team_id: string | null;
      status_name: string;
      category: BoardStatusOption["category"];
    }[];
    const childAccess = await accessFor(childRows.map(({ id }) => id));
    const masksByProfiles = new Map<string, Set<string>>();
    const noProfiles = new Set<string>();
    const masksFor = async (profiles = noProfiles) => {
      const key = JSON.stringify([...profiles].sort());
      let masks = masksByProfiles.get(key);
      if (!masks) {
        masks = await access.maskedFields(profiles);
        masksByProfiles.set(key, masks);
      }
      return masks;
    };
    const childrenByParent = new Map<string, typeof childRows>();
    for (const child of childRows) {
      const seen = childAccess.get(child.id);
      if (seen?.level !== "full") continue;
      const teamMasked = (await masksFor(seen.profiles)).has("team");
      const children = childrenByParent.get(child.parent_id) ?? [];
      children.push(teamMasked ? { ...child, team_id: null } : child);
      childrenByParent.set(child.parent_id, children);
    }

    // Resolve only unmasked coordinators of displayed cards, once per request.
    // Keep this projection request-local so identity and permission changes are visible immediately.
    const valuesById = new Map<string, { values: Record<string, unknown>; masked: Set<string> }>();
    const coordinatorIds = new Set<string>();
    for (const item of shown) {
      const values = JSON.parse(item.field_values) as Record<string, unknown>;
      const masked = await masksFor(accs.get(item.id)?.profiles);
      for (const key of masked) delete values[key];
      valuesById.set(item.id, { values, masked });
      if (typeof values.coordinator === "string") coordinatorIds.add(values.coordinator);
    }
    const coordinators = new Map(
      (coordinatorIds.size
        ? ((await db
            .prepare(
              `SELECT u.id, u.name, u.email, u.deactivated_at IS NOT NULL AS deactivated
             FROM ${jsonEach(db)}(?) j JOIN users u ON u.id = j.value`,
            )
            .all(JSON.stringify([...coordinatorIds]))) as PersonRefRow[])
        : []
      ).map((person) => [person.id, toPersonRef(person)]),
    );

    const dims = await dimensionFields(teams, guilds);
    const seenDims = new Set<string>();
    const schemeMap: Record<string, BoardStatusOption[]> = {};
    const unavailable = new Map<string, Map<string, string[]>>();
    const today = new Date().toISOString().slice(0, 10);
    for (const item of shown) {
      const scheme = `${item.type_id}:${item.space_id}`;
      if (!schemeMap[scheme]) {
        const workflow = await schemes.get(viewer, item.type_id, item.space_id);
        schemeMap[scheme] = workflow.statuses.map((status) => ({
          id: status.id,
          name: status.name,
          category: status.category,
          waiting: status.waiting,
          outcomes: status.outcomes,
        }));
        const absence = isAbsenceType(item.type_id);
        if (workflow.strictOrder || absence) {
          const byOrigin = new Map<string, string[]>();
          for (const from of workflow.statuses) {
            const excluded = workflow.statuses
              .filter(
                (to) =>
                  to.id !== from.id &&
                  ((absence && to.category === "in_progress") || !canTransition(workflow, from.id, to.id)),
              )
              .map((to) => to.id);
            if (excluded.length) byOrigin.set(from.id, excluded);
          }
          unavailable.set(scheme, byOrigin);
        }
      }
    }
    const result = shown.map((item): BoardCard => {
      const scheme = `${item.type_id}:${item.space_id}`;
      const { values, masked } = valuesById.get(item.id)!;
      const unavailableStatusIds = unavailable.get(scheme)?.get(item.status_id);
      // A protected deadline must not be reconstructed from its plan fallback.
      const hideDates = masked.has("due_date");
      const startDate = hideDates || masked.has("startDate") ? null : item.start_date;
      const endDate = hideDates || masked.has("endDate") ? null : item.end_date;
      const due = typeof values.due_date === "string" ? values.due_date : endDate;
      const team = typeof values.team === "string" ? values.team : null;
      const streams = Array.isArray(values.stream) ? (values.stream as string[]) : [];
      const sum = summaries.get(item.id);
      const own: BoardCard["dims"] = {};
      const children = childrenByParent.get(item.id) ?? [];
      const manualTeams =
        !masked.has("involvedTeams") && Array.isArray(values.involvedTeams)
          ? values.involvedTeams.filter((value): value is string => typeof value === "string")
          : [];
      const involvedTeams = masked.has("involvedTeams")
        ? []
        : [...new Set([...manualTeams, ...children.flatMap(({ team_id }) => (team_id ? [team_id] : []))])]
            .filter((id) => teams.has(id))
            .map((id) => ({ id, name: teams.get(id)! }));
      const coordinator =
        !masked.has("coordinator") && typeof values.coordinator === "string"
          ? (coordinators.get(values.coordinator) ?? null)
          : null;
      const sharedWork =
        !team && (manualTeams.length || coordinator) && involvedTeams.length
          ? {
              parts: children.map((child) => ({
                id: child.id,
                key: child.key,
                title: child.title,
                team:
                  child.team_id && teams.has(child.team_id)
                    ? { id: child.team_id, name: teams.get(child.team_id)! }
                    : null,
                statusName: child.status_name,
                done: child.category === "done",
              })),
              done: children.filter(({ category }) => category === "done").length,
              total: children.length,
            }
          : undefined;
      for (const field of dims.fields) {
        const raw = values[field.key];
        const list = (Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === "" ? [] : [raw]).map(
          String,
        );
        if (!list.length) continue;
        seenDims.add(field.key);
        own[field.key] = list.map((id) => ({ id, name: dims.label(id) }));
      }
      return {
        id: item.id,
        key: item.key,
        title: item.title,
        typeId: item.type_id,
        typeKey: typeKeys.get(item.type_id) ?? "",
        spaceId: item.space_id,
        statusId: item.status_id,
        statusName: item.status_name,
        category: item.status_category,
        waiting: item.status_waiting === 1,
        countsLoad: item.counts_load === 1,
        aged: item.aged === 1 || item.aged === true,
        outcome: item.outcome,
        scheme,
        version: item.version,
        priority: item.priority,
        assignees: sum?.assignees ?? [],
        numbers: sum?.numbers ?? [],
        startDate,
        endDate,
        due: due ?? null,
        overdue: Boolean(due && due < today && item.status_category !== "done"),
        team: team ? { id: team, name: teams.get(team) ?? team } : null,
        involvedTeams,
        coordinator,
        ...(sharedWork ? { sharedWork } : {}),
        streams: streams.map((id) => ({ id, name: guilds.get(id) ?? id })),
        parents: parentsOf.get(item.id) ?? [],
        ...(linksOf.has(item.id) ? { links: linksOf.get(item.id) ?? [] } : {}),
        ...(!sharedWork && children.length ? { children: children.map(({ key, title }) => ({ key, title })) } : {}),
        progress: sum?.progress ?? null,
        coverage: sum?.coverage ?? 0,
        blocked: item.blocked === 1,
        tags: JSON.parse(item.tags) as string[],
        dims: own,
        rank: ranks.get(item.id) ?? null,
        permissions: {
          bulk: !!accs.get(item.id)?.rights.has("bulk"),
          edit: item.archived_at === null && !!accs.get(item.id)?.rights.has("edit"),
          dates: item.archived_at === null && !hideDates && !!accs.get(item.id)?.rights.has("dates"),
          assign: item.archived_at === null && !!accs.get(item.id)?.rights.has("assign"),
          status: item.archived_at === null && !!accs.get(item.id)?.rights.has("status"),
        },
        canMove: item.archived_at === null && !!accs.get(item.id)?.rights.has("status"),
        ...(unavailableStatusIds ? { unavailableStatusIds } : {}),
      };
    });
    // Дорожки и чипы-фильтры TQL: тот же разборщик и те же права; запрос сужен до карточек доски.
    const shownIds = result.map((card) => card.id);
    const cardsById = new Map(result.map((card) => [card.id, card]));
    const reworkRows = (await db
      .prepare(
        `SELECT r.ticket_id, r.feature_id, r.decision, r.fix_state, r.rework_rounds,
           CASE WHEN s.id=${jsonExtract(db)}(w.roles_json,'$.review') THEN 1 ELSE 0 END AS in_review
         FROM ticket_rework r JOIN ${jsonEach(db)}(?) j ON j.value = r.feature_id
         JOIN tickets b ON b.id=r.ticket_id JOIN scheme_statuses s ON s.id=b.status_id
         LEFT JOIN workflow_scheme_bindings w ON w.scheme_id=s.scheme_id
         WHERE r.feature_id IS NOT NULL`,
      )
      .all(list)) as {
      ticket_id: string;
      feature_id: string;
      decision: "before_acceptance" | "later" | "wont_fix" | null;
      fix_state: "waiting_fix" | "waiting_review";
      rework_rounds: number;
      in_review: number;
    }[];
    for (const item of reworkRows) {
      const feature = cardsById.get(item.feature_id);
      const bug = cardsById.get(item.ticket_id);
      // Board filters and access apply to both cards, including the nested representation.
      if (!feature || !bug || bug.category === "done") continue;
      feature.rework ??= { awaiting: 0, active: 0, known: 0, bugs: [] };
      if (item.decision === null) feature.rework.awaiting += 1;
      if (item.decision === "before_acceptance") feature.rework.active += 1;
      if (item.decision === "later") feature.rework.known += 1;
      feature.rework.bugs.push({
        id: bug.id,
        key: bug.key,
        title: bug.title,
        statusName: bug.statusName,
        inReview: item.in_review === 1,
        version: bug.version,
        decision: item.decision,
        fixState: item.fix_state,
        rounds: item.rework_rounds,
        assignees: bug.assignees,
        canFix: false,
      });
      if (item.decision === "before_acceptance") bug.reworkStoryIds = [feature.id];
    }
    const lanes = JSON.parse(row.tql_lanes) as BoardFilter[];
    const chips = JSON.parse(row.tql_chips) as BoardFilter[];
    const hits = await tql.matchCandidates(
      viewer,
      [...lanes, ...chips].map((item) => item.query),
      shownIds,
      ctx,
      accs,
    );
    return {
      cards: result,
      schemes: schemeMap,
      hiddenDone,
      overflow,
      dimensions: dims.fields.filter((field) => seenDims.has(field.key)).map(({ key, name }) => ({ key, name })),
      laneHits: Object.fromEntries(lanes.map((item, index) => [item.id, hits[index]!])),
      chipHits: Object.fromEntries(chips.map((item, index) => [item.id, hits[lanes.length + index]!])),
    };
  }

  return cards;
}
