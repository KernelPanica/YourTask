import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
export type MembershipCoverage = {
  coverageFrom: string;
  intervals: { kind: "team" | "guild"; id: string; name: string; from: string; until: string | null; manages?: true }[];
};
type Event = {
  id: number;
  kind: "team" | "guild";
  group_id: string;
  user_id: string;
  name: string;
  at: number;
  event: "present" | "join" | "leave";
};
export function membershipIntervals(events: Event[], coverage: number) {
  const result = new Map<string, MembershipCoverage>(),
    active = new Map<string, MembershipCoverage["intervals"][number]>();
  for (const event of events) {
    const person = result.get(event.user_id) ?? { coverageFrom: new Date(coverage).toISOString(), intervals: [] };
    result.set(event.user_id, person);
    const key = JSON.stringify([event.user_id, event.kind, event.group_id]);
    if (event.event === "leave") {
      const interval = active.get(key);
      if (interval) {
        interval.until = new Date(Math.max(event.at, Date.parse(interval.from))).toISOString();
        active.delete(key);
      }
      continue;
    }
    if (active.has(key)) continue;
    const interval = {
      kind: event.kind,
      id: event.group_id,
      name: event.name,
      from: new Date(Math.max(coverage, event.at)).toISOString(),
      until: null,
    };
    person.intervals.push(interval);
    active.set(key, interval);
  }
  return result;
}
/** Only own memberships or groups currently managed by this viewer. No earlier dates are inferred. */
export async function readMembershipHistory(
  db: Database,
  viewerId: string,
  userIds: string[],
  includeManagers = false,
) {
  const coverage = (await db.prepare("SELECT started_at FROM membership_history_coverage WHERE id=1").get()) as {
    started_at: number;
  };
  const each = jsonEach(db),
    ids = JSON.stringify(userIds);
  const events = async (source: "membership_history" | "management_history") =>
    (await db
      .prepare(
        `SELECT h.*,g.name FROM ${source} h JOIN feature_teams g ON g.id=h.group_id
    JOIN ${each}(?) u ON u.value=h.user_id WHERE h.kind='team' AND g.is_test=0 AND (g.pm_id=? OR h.user_id=?)
    UNION ALL SELECT h.*,g.name FROM ${source} h JOIN guilds g ON g.id=h.group_id
    JOIN ${each}(?) u ON u.value=h.user_id WHERE h.kind='guild' AND g.is_test=0 AND (g.lead_id=? OR h.user_id=?)
    ORDER BY at,id`,
      )
      .all(ids, viewerId, viewerId, ids, viewerId, viewerId)) as Event[];
  const result = membershipIntervals(await events("membership_history"), coverage.started_at);
  for (const id of userIds)
    if (!result.has(id)) result.set(id, { coverageFrom: new Date(coverage.started_at).toISOString(), intervals: [] });
  // This is a second timeline. A manager can simultaneously be a member.
  // Never reuse this evidence for Task permissions or expand the supplied roster.
  if (includeManagers) {
    for (const [id, record] of membershipIntervals(await events("management_history"), coverage.started_at)) {
      result.get(id)?.intervals.push(...record.intervals.map((i) => ({ ...i, manages: true as const })));
    }
  }
  return result;
}
