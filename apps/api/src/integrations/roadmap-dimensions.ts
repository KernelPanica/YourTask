import type { TimelineEstimate } from "@yourtask/contracts";
import { timelineEstimates } from "./timeline-estimates.js";
import { STATUS_COUNTS_LOAD } from "../wip/loads.js";
import type { Database } from "../db/index.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import type { TicketService } from "../tickets/service.js";
import type { UserRow } from "../auth/sessions.js";

type Label = { id: string; name: string };
type Dimensions = {
  estimates: TimelineEstimate[];
  predecessors: string[];
  dependencyIncomplete: boolean;
  links: { typeId: string; typeName: string; key: string; title: string }[];
  dueDate: string | null;
  type: Label[];
  space: Label[];
  team: Label[];
  guild: Label[];
  goal: Label[];
  parent: Label[];
  size: string | null;
  category: string;
  absence: boolean;
  waiting: boolean;
  countsLoad: boolean;
  archived: boolean;
  workCategory: string | null;
  cancelled: boolean;
  blocked: boolean;
};
export async function roadmapDimensions(db: Database, tickets: TicketService, viewer: UserRow, ids: string[]) {
  const result = new Map<string, Dimensions>();
  if (!ids.length) return result;
  const ctx = await tickets.access.context(viewer);
  const access = await tickets.access.evaluateMany(viewer, ids, ctx);
  const profiles = new Map([...access].filter(([, a]) => a.level === "full").map(([id, a]) => [id, a.profiles]));
  const masks = await tickets.access.maskedFieldsFor(profiles);
  const param = JSON.stringify([...profiles.keys()]),
    each = jsonEach(db),
    extract = jsonExtract(db);
  const rows = (await db
    .prepare(
      `SELECT t.id,t.type_id,t.space_id,space.name AS space_name,t.field_values,ty.name AS type_name,${extract}(t.field_values,'$.due_date') AS due_date,ty.key AS type_key,ty.activity_category,s.category,s.waiting,${STATUS_COUNTS_LOAD} AS counts_load,
 t.archived_at,t.outcome,t.blocked,team.id AS team_id,team.name AS team_name
 FROM tickets t JOIN ticket_types ty ON ty.id=t.type_id JOIN ${each}(?) j ON j.value=t.id JOIN scheme_statuses s ON s.id=t.status_id
 JOIN spaces space ON space.id=t.space_id
 LEFT JOIN feature_teams team ON team.id=${extract}(t.field_values,'$.team') AND team.is_test=0
 WHERE t.is_test=0 AND t.deleted_at IS NULL`,
    )
    .all(param)) as {
    id: string;
    space_id: string;
    space_name: string;
    field_values: string;
    category: string;
    type_id: string;
    type_name: string;
    type_key: string;
    activity_category: string | null;
    archived_at: number | null;
    waiting: number;
    counts_load: number;
    outcome: string | null;
    blocked: number;
    team_id: string | null;
    team_name: string | null;
    due_date: string | null;
  }[];
  const estimates = await timelineEstimates(db, viewer, rows, masks);
  for (const row of rows) {
    const mask = masks.get(row.id);
    result.set(row.id, {
      estimates: estimates.get(row.id) ?? [],
      predecessors: [],
      dependencyIncomplete: false,
      links: [],
      dueDate: mask?.has("due_date") ? null : row.due_date,
      type: [{ id: row.type_id, name: row.type_name }],
      space: [{ id: row.space_id, name: row.space_name }],
      category: row.category,
      absence: row.type_key === "absence",
      waiting: !!row.waiting,
      countsLoad: row.counts_load === 1,
      archived: row.archived_at !== null,
      workCategory: row.activity_category,
      cancelled: row.outcome === "cancelled",
      blocked: !!row.blocked,
      team: mask && !mask.has("team") && row.team_id && row.team_name ? [{ id: row.team_id, name: row.team_name }] : [],
      // Compatibility label only. Group identities use the estimate field,
      // scale and value IDs from the already batched, masked metadata.
      size: (estimates.get(row.id) ?? []).find((e) => e.kind === "rough")?.valueLabel ?? null,
      guild: [],
      parent: [],
      goal: [],
    });
  }
  const streams = (await db
    .prepare(
      `SELECT DISTINCT t.id,g.id AS gid,g.name FROM tickets t JOIN ${each}(?) j ON j.value=t.id
 JOIN ${each}(t.field_values,'$.stream') stream ON 1=1 JOIN guilds g ON g.id=stream.value AND g.is_test=0`,
    )
    .all(param)) as { id: string; gid: string; name: string }[];
  for (const s of streams)
    if (masks.has(s.id) && !masks.get(s.id)!.has("stream")) result.get(s.id)?.guild.push({ id: s.gid, name: s.name });
  const ancestors = (await db
    .prepare(
      `SELECT c.descendant_id AS child,t.id,t.key,t.title,ty.key AS kind,p.child_id AS direct
 FROM ticket_closure c JOIN ${each}(?) j ON j.value=c.descendant_id
 JOIN tickets t ON t.id=c.ancestor_id JOIN ticket_types ty ON ty.id=t.type_id
 LEFT JOIN ticket_parents p ON p.child_id=c.descendant_id AND p.parent_id=t.id
 WHERE c.depth>0 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND t.is_test=0 AND (ty.key='goal' OR p.child_id IS NOT NULL)`,
    )
    .all(param)) as { child: string; id: string; key: string; title: string; kind: string; direct: string | null }[];
  const parents = [...new Set(ancestors.map((row) => row.id))];
  const allowed = new Set<string>();
  for (let i = 0; i < parents.length; i += 100)
    for (const [id, a] of await tickets.access.evaluateMany(viewer, parents.slice(i, i + 100), ctx))
      if (a.level === "full") allowed.add(id);
  for (const row of ancestors)
    if (allowed.has(row.id)) {
      const label = { id: row.key, name: row.key + " · " + row.title };
      if (row.direct) result.get(row.child)?.parent.push(label);
      if (row.kind === "goal") result.get(row.child)?.goal.push(label);
    }
  // Check both endpoints before exposing a link, including links outside this page.
  const edges = (await db
    .prepare(
      `SELECT l.from_id,l.to_id,k.id AS type_id,k.key AS type_key,k.name AS type_name,
    o.value AS owner,t.id,t.key,t.title FROM ticket_links l JOIN link_types k ON k.id=l.type_id
    JOIN ${each}(?) o ON o.value=l.from_id OR o.value=l.to_id
    JOIN tickets t ON t.id=CASE WHEN l.from_id=o.value THEN l.to_id ELSE l.from_id END
    WHERE t.archived_at IS NULL AND t.deleted_at IS NULL AND t.is_test=0`,
    )
    .all(param)) as {
    owner: string;
    from_id: string;
    to_id: string;
    type_id: string;
    type_key: string;
    type_name: string;
    id: string;
    key: string;
    title: string;
  }[];
  const endpointIds = [...new Set(edges.map((edge) => edge.id))];
  const endpointAccess = new Map<string, boolean>();
  for (let i = 0; i < endpointIds.length; i += 100)
    for (const [id, a] of await tickets.access.evaluateMany(viewer, endpointIds.slice(i, i + 100), ctx))
      endpointAccess.set(id, a.level === "full");
  for (const edge of edges) {
    for (const id of [edge.owner]) {
      const target = result.get(id);
      if (!target || edge.id === id) continue;
      if (!endpointAccess.get(edge.id)) {
        if (edge.type_key === "blocks" && edge.to_id === id) target.dependencyIncomplete = true;
        continue;
      }
      if (!target.links.some((link) => link.typeId === edge.type_id && link.key === edge.key))
        target.links.push({ typeId: edge.type_id, typeName: edge.type_name, key: edge.key, title: edge.title });
      if (edge.type_key === "blocks" && edge.to_id === id) target.predecessors.push(edge.key);
    }
  }
  return result;
}
