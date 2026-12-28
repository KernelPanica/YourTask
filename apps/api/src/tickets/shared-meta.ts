import { flatMapSeries } from "../db/series.js";
import { jsonEach, jsonExtract } from "../db/product-sql.js";
import type { SharedTeam } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { json } from "../ticket-types/common.js";
import { notifier } from "../notifications/service.js";
import { visibleSql } from "../directory/common.js";

export async function involvedTeamIds(db: Database, ticketId: string): Promise<string[]> {
  const row = (await db.prepare("SELECT field_values FROM tickets WHERE id = ?").get(ticketId)) as
    | { field_values: string }
    | undefined;
  const values = json<Record<string, unknown>>(row?.field_values ?? "{}", {});
  const manual = Array.isArray(values.involvedTeams)
    ? values.involvedTeams.filter((id): id is string => typeof id === "string")
    : [];
  const children = (await db
    .prepare(
      `SELECT ${jsonExtract(db)}(t.field_values, '$.team') AS team FROM ticket_parents p JOIN tickets t ON t.id = p.child_id WHERE p.parent_id = ? AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id)`,
    )
    .all(ticketId)) as { team: string | null }[];
  return [...new Set([...manual, ...children.flatMap(({ team }) => (team ? [team] : []))])];
}

export async function sharedTeams(
  db: Database,
  viewer: UserRow,
  ticketId: string,
  source: "all" | "children" = "all",
): Promise<SharedTeam[]> {
  const row = (await db.prepare("SELECT field_values FROM tickets WHERE id = ?").get(ticketId)) as
    | { field_values: string }
    | undefined;
  const values = json<Record<string, unknown>>(row?.field_values ?? "{}", {});
  const manual =
    source !== "children" && Array.isArray(values.involvedTeams)
      ? values.involvedTeams.filter((id): id is string => typeof id === "string")
      : [];
  const children = (await db
    .prepare(
      `SELECT t.id, ${jsonExtract(db)}(t.field_values, '$.team') AS team FROM ticket_parents p JOIN tickets t ON t.id = p.child_id
      WHERE p.parent_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
        AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id=t.id)`,
    )
    .all(ticketId)) as { id: string; team: string | null }[];
  const access = accessService(db);
  const seen = await access.evaluateMany(
    viewer,
    children.map(({ id }) => id),
  );
  const ids = [
    ...new Set([
      ...manual,
      ...(await flatMapSeries(children, async ({ id, team }) => {
        const visibility = seen.get(id);
        return team && visibility?.level === "full" && !(await access.maskedFields(visibility.profiles)).has("team")
          ? [team]
          : [];
      })),
    ]),
  ];
  return (await db
    .prepare(
      `SELECT id, name FROM feature_teams WHERE id IN (SELECT value FROM ${jsonEach(db)}(?)) AND ${visibleSql(viewer)} ORDER BY name`,
    )
    .all(JSON.stringify(ids))) as SharedTeam[];
}

export async function notifyShared(
  db: Database,
  ticketId: string,
  kind: "shared_status_changed" | "shared_dates_changed" | "shared_child_added",
  actorId: string | null,
  change: { from?: string | null; to?: string | null; childId?: string } = {},
) {
  const row = (await db
    .prepare("SELECT field_values FROM tickets WHERE id = ? AND deleted_at IS NULL")
    .get(ticketId)) as { field_values: string } | undefined;
  if (!row) return;
  const values = json<Record<string, unknown>>(row.field_values, {});
  if (values.team) return;
  if (!values.coordinator && (!Array.isArray(values.involvedTeams) || values.involvedTeams.length === 0)) return;
  const ids = await involvedTeamIds(db, ticketId);
  if (!ids.length) return;
  const recipients = (
    (await db
      .prepare(
        `SELECT DISTINCT pm_id AS id FROM feature_teams WHERE id IN (SELECT value FROM ${jsonEach(db)}(?)) AND pm_id IS NOT NULL`,
      )
      .all(JSON.stringify(ids))) as { id: string }[]
  ).map(({ id }) => id);
  await notifier(db).publish({ kind, actorId, recipients, entries: [{ ticketId, ...change }] });
}
