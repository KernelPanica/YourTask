import type { PersonRef, Ticket, WorkflowTypeBindings } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { toPersonRef, type PersonRefRow } from "../directory/common.js";

/** Resolve once per ticket. Rework decisions and ordinary edits use the same server projection. */
export async function projectFeatureOwner(
  db: Database,
  ticket: Ticket,
  personRef: (id: string | null) => Promise<PersonRef | null>,
  config: WorkflowTypeBindings,
) {
  if (!config.feature) return;
  if (config.owner.sources.includes("assignees")) {
    const active = ticket.people.assignees.filter((person) => !person.deactivated);
    ticket.people.owners = active;
    ticket.people.owner = active.length === 1 ? active[0]! : null;
    ticket.canSetOwner = false;
    return;
  }
  const [sole] = ticket.people.assignees;
  if (ticket.people.assignees.length === 1 && sole && !sole.deactivated) {
    // Use the live assignment, including after bulk edits and integrations. Never
    // copy it into the legacy override, where it could outlive a reassignment.
    ticket.people.owner = sole;
    ticket.canSetOwner = false;
    return;
  }
  const row = (await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.deactivated_at IS NOT NULL AS deactivated
     FROM ticket_types ty
     LEFT JOIN ticket_rework r ON r.ticket_id=?
     LEFT JOIN users u ON u.id=r.owner_id AND u.deactivated_at IS NULL
     WHERE ty.id=?`,
    )
    .get(ticket.id, ticket.typeId)) as (PersonRefRow | { id: null }) | undefined;
  if (!row) return;
  const customer = ticket.people.customer;
  let owner = row.id !== null ? toPersonRef(row) : null;
  for (const source of config.owner.sources) {
    if (owner || source === "none") break;
    if (source === "customer") {
      if (customer && !customer.deactivated) owner = customer;
      continue;
    }
    const field = await workflowOwnerFieldKey(
      db,
      ticket.typeId,
      config.owner.teamKind === "feature_team" ? config.teamFieldId : config.streamsFieldId,
      config.owner.teamKind === "feature_team" ? "feature_teams" : "guilds",
    );
    const value = field ? ticket.values[field] : null;
    const ids = Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : typeof value === "string"
        ? [value]
        : [];
    if (!ids.length) continue;
    const featureTeam = config.owner.teamKind === "feature_team";
    const candidates = (await db
      .prepare(
        `SELECT g.${featureTeam ? "pm_id" : "lead_id"} AS person_id FROM ${featureTeam ? "feature_teams" : "guilds"} g JOIN users u ON u.id=g.${featureTeam ? "pm_id" : "lead_id"} WHERE g.id IN (${ids.map(() => "?").join(",")}) AND u.deactivated_at IS NULL ${config.owner.teamKind === "design_guild" ? "AND g.is_game_design=1" : ""} ORDER BY g.id`,
      )
      .all(...ids)) as { person_id: string }[];
    const distinct = [...new Set(candidates.map((c) => c.person_id))];
    if (distinct.length > 1 && config.owner.ambiguity === "empty") break;
    owner = await personRef(distinct[0] ?? null);
  }
  ticket.people.owner = owner;
  ticket.canSetOwner = ticket.permissions.edit && !ticket.archived;
}

/** Compile owner lookup once per search; no per-card resolution queries. */
export async function featureOwnerSql(db: Database) {
  const { jsonEach } = await import("../db/product-sql.js");
  const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
  const configs = (await db.prepare("SELECT type_id,config_json FROM workflow_type_bindings").all()) as {
    type_id: string;
    config_json: string;
  }[];
  const fields = (await db
    .prepare(
      "SELECT f.id,f.key,tf.type_id,d.source FROM ticket_fields f JOIN ticket_type_fields tf ON tf.field_id=f.id JOIN dimensions d ON d.id=f.dimension_id WHERE f.kind='dimension'",
    )
    .all()) as { id: string; key: string; type_id: string; source: string }[];
  const clauses: string[] = [];
  const shared: string[] = [];
  for (const row of configs) {
    const config = JSON.parse(row.config_json) as WorkflowTypeBindings;
    if (!config.feature) continue;
    if (config.owner.sources.includes("assignees")) {
      shared.push(row.type_id);
      continue;
    }
    const stops = new Map<number, string>();
    const sources = [
      // Count all assignments before checking activity, just like the card.
      `(SELECT MIN(u.id) FROM ticket_people p LEFT JOIN users u ON u.id=p.user_id AND u.deactivated_at IS NULL
        WHERE p.ticket_id=t.id AND p.role='assignee' HAVING COUNT(*)=1)`,
      `(SELECT rw.owner_id FROM ticket_rework rw JOIN users u ON u.id=rw.owner_id WHERE rw.ticket_id=t.id AND u.deactivated_at IS NULL)`,
    ];
    for (const source of config.owner.sources) {
      if (source === "none") break;
      if (source === "customer") {
        sources.push(
          `(SELECT p.user_id FROM ticket_people p JOIN users u ON u.id=p.user_id WHERE p.ticket_id=t.id AND p.role='customer' AND u.deactivated_at IS NULL ORDER BY p.position LIMIT 1)`,
        );
        continue;
      }
      const team = config.owner.teamKind === "feature_team";
      const key = fields.find(
        (f) =>
          f.type_id === row.type_id &&
          f.source === (team ? "feature_teams" : "guilds") &&
          f.id === (team ? config.teamFieldId : config.streamsFieldId),
      )?.key;
      if (!key) continue;
      const person = team ? "pm_id" : "lead_id";
      const where = `FROM ${team ? "feature_teams" : "guilds"} g JOIN users u ON u.id=g.${person} WHERE g.id IN (SELECT value FROM ${jsonEach(db)}(t.field_values,${literal("$.".concat(key))})) AND u.deactivated_at IS NULL ${config.owner.teamKind === "design_guild" ? "AND g.is_game_design=1" : ""}`;
      const selected = `(SELECT g.${person} ${where} ORDER BY g.id LIMIT 1)`;
      if (config.owner.ambiguity === "empty")
        stops.set(sources.length, `(SELECT COUNT(DISTINCT g.${person}) ${where})>1`);
      sources.push(
        config.owner.ambiguity === "empty"
          ? `CASE WHEN (SELECT COUNT(DISTINCT g.${person}) ${where})=1 THEN ${selected} END`
          : selected,
      );
    }
    let expression = "NULL";
    for (let i = sources.length - 1; i >= 0; i--) {
      const fallback = `COALESCE(${sources[i]},${expression})`;
      expression = stops.has(i) ? `CASE WHEN ${stops.get(i)} THEN NULL ELSE ${fallback} END` : fallback;
    }
    clauses.push(`WHEN t.type_id=${literal(row.type_id)} THEN ${expression}`);
  }
  return { single: clauses.length ? `CASE ${clauses.join(" ")} END` : "NULL", shared };
}

async function workflowOwnerFieldKey(db: Database, typeId: string, fieldId: string | null, source: string) {
  if (!fieldId) return null;
  const row = (await db
    .prepare(
      "SELECT f.key FROM ticket_fields f JOIN ticket_type_fields tf ON tf.field_id=f.id JOIN dimensions d ON d.id=f.dimension_id WHERE tf.type_id=? AND f.id=? AND f.kind='dimension' AND d.source=?",
    )
    .get(typeId, fieldId, source)) as { key: string } | undefined;
  return row?.key ?? null;
}
