import { jsonEach } from "../db/product-sql.js";
import { planning } from "./planning-settings.js";
import { coreSpaceMembership } from "./core-space-membership.js";
import { AppError } from "../errors.js";
import { readMembershipHistory } from "./membership-history.js";
import type { GroupRef, YourDashPeopleResponse, YourDashPerson } from "@yourtask/contracts";
import type { Database } from "../db/index.js";

interface PersonRow {
  id: string;
  subject: string;
  name: string;
  wipLimit: number | null;
  deactivatedAt: number | null;
}

type MembershipRow = GroupRef & { userId: string };

/**
 * Projects the current delegated viewer's directory scope. A verified YourSpace subject is
 * required; roles and assertion claims never widen PM/lead relationships here.
 */
export async function listYourDashPeople(
  db: Database,
  viewerSubject: string,
  scope: "current" | "history" | "activity" = "history",
  period?: { from: string; to: string },
  coreSpaceId?: string,
  // Only workload passes the exact roster it has already authorized in this snapshot.
  projectMembers?: readonly string[],
): Promise<YourDashPeopleResponse | null> {
  const day = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
  if (
    period &&
    (!day(period.from) ||
      !day(period.to) ||
      period.from > period.to ||
      Date.parse(period.to) - Date.parse(period.from) > 92 * 86400000 ||
      period.to > new Date().toISOString().slice(0, 10))
  )
    throw new AppError(400, "validation_failed", "Choose a bounded historical activity period (at most93 days)");
  const includeInactive = scope === "activity" && !!period;
  // Keep viewer resolution, membership visibility and projection in the same database snapshot.
  return await db.transaction(async () => {
    const viewer = (await db
      .prepare(
        `SELECT id FROM users
      WHERE yourspace_subject = ? AND trim(yourspace_subject) <> ''
      AND is_test = 0 AND deactivated_at IS NULL`,
      )
      .get(viewerSubject)) as { id: string } | undefined;
    if (!viewer) return null;
    const viewerId = viewer.id;

    // A report may cover an earlier membership. A current profile must never
    // regain visibility just because an old membership event still exists.
    const historyFilter =
      scope !== "current"
        ? ` OR EXISTS (
        SELECT 1 FROM membership_history h JOIN feature_teams g ON g.id=h.group_id
        WHERE h.kind='team' AND h.user_id=u.id AND g.pm_id=? AND g.is_test=0)
        OR EXISTS (SELECT 1 FROM membership_history h JOIN guilds g ON g.id=h.group_id
        WHERE h.kind='guild' AND h.user_id=u.id AND g.lead_id=? AND g.is_test=0)`
        : "";
    const rows = (await db
      .prepare(
        `SELECT u.id, u.yourspace_subject AS subject, u.name, u.wip_limit AS "wipLimit",u.deactivated_at AS "deactivatedAt"
      FROM users u
      WHERE u.is_test = 0 AND (u.deactivated_at IS NULL OR ?=1)
      AND u.yourspace_subject IS NOT NULL AND trim(u.yourspace_subject) <> ''
      AND ${
        projectMembers
          ? `u.id IN (SELECT value FROM ${jsonEach(db)}(?))`
          : `(u.id = ? OR EXISTS (
        SELECT 1 FROM feature_team_members m JOIN feature_teams g ON g.id = m.team_id
        WHERE m.user_id = u.id AND g.pm_id = ? AND g.is_test = 0
      ) OR EXISTS (
        SELECT 1 FROM guild_members m JOIN guilds g ON g.id = m.guild_id
        WHERE m.user_id = u.id AND g.lead_id = ? AND g.is_test = 0
      )${historyFilter})`
      } ORDER BY lower(u.name), u.id`,
      )
      .all(
        includeInactive ? 1 : 0,
        ...(projectMembers
          ? [JSON.stringify(projectMembers)]
          : [viewerId, viewerId, viewerId, ...(scope !== "current" ? [viewerId, viewerId] : [])]),
      )) as PersonRow[];

    async function groupsOf(
      table: "feature_teams" | "guilds",
      members: "feature_team_members" | "guild_members",
      groupColumn: "team_id" | "guild_id",
      managerColumn: "pm_id" | "lead_id",
    ) {
      const memberships = (await db
        .prepare(
          `SELECT * FROM (
        SELECT m.user_id AS "userId", g.id, g.name
        FROM ${members} m JOIN ${table} g ON g.id = m.${groupColumn}
        WHERE g.is_test = 0 AND (g.${managerColumn} = ? OR m.user_id = ?)
        UNION
        SELECT g.${managerColumn} AS "userId", g.id, g.name
        FROM ${table} g WHERE g.is_test = 0 AND g.${managerColumn} = ?
        ) visible_groups ORDER BY lower(name), id`,
        )
        .all(viewerId, viewerId, viewerId)) as MembershipRow[];
      const groups = new Map<string, GroupRef[]>();
      for (const { userId, id, name } of memberships) {
        const refs = groups.get(userId) ?? [];
        refs.push({ id, name });
        groups.set(userId, refs);
      }
      return groups;
    }

    const teams = await groupsOf("feature_teams", "feature_team_members", "team_id", "pm_id");
    const guilds = await groupsOf("guilds", "guild_members", "guild_id", "lead_id");
    // The catalog subject is unique, and EXISTS keeps multi-group membership to one person row.
    const membership =
      scope === "current"
        ? undefined
        : await readMembershipHistory(
            db,
            viewerId,
            rows.map((row) => row.id),
            scope === "activity",
          );
    const core = await coreSpaceMembership(
      db,
      viewerId,
      rows.map((r) => r.id),
      projectMembers ? undefined : coreSpaceId,
    );
    const slices = await planning(db);
    const memberships = new Map<string, NonNullable<YourDashPerson["spaceMemberships"]>>();
    for (const slice of projectMembers ? [] : slices.slices) {
      const members =
        slice.spaceId === coreSpaceId
          ? core
          : await coreSpaceMembership(
              db,
              viewerId,
              rows.map((r) => r.id),
              slice.spaceId,
            );
      for (const [id, m] of members)
        memberships.set(id, [...(memberships.get(id) ?? []), { ...m, spaceName: slice.label }]);
    }
    const items: YourDashPerson[] = rows.flatMap((row) => {
      const history = membership?.get(row.id);
      if (row.deactivatedAt !== null) {
        if (!includeInactive || !period || !history) return [];
        const from = Date.parse(period.from),
          until = Date.parse(period.to) + 86400000;
        const intervals = history.intervals
          .map((i) => ({
            ...i,
            until: new Date(
              Math.min(row.deactivatedAt!, i.until === null ? Infinity : Date.parse(i.until)),
            ).toISOString(),
          }))
          .filter((i) => Date.parse(i.from) < Date.parse(i.until));
        if (!intervals.some((i) => Date.parse(i.from) < until && Date.parse(i.until) > from)) return [];
        return [
          {
            id: row.id,
            subject: row.subject,
            name: row.name,
            wipLimit: row.wipLimit,
            active: false as const,
            deactivatedAt: new Date(row.deactivatedAt).toISOString(),
            membership: { ...history, intervals },
            teams: [],
            guilds: [],
          },
        ];
      }
      return [
        {
          id: row.id,
          subject: row.subject,
          name: row.name,
          wipLimit: row.wipLimit,
          ...(history ? { membership: history } : {}),
          teams: teams.get(row.id) ?? [],
          guilds: guilds.get(row.id) ?? [],
        },
      ];
    });
    return {
      items: items.map((item) => ({
        ...item,
        ...(memberships.has(item.id) ? { spaceMemberships: memberships.get(item.id)! } : {}),
        ...(core.has(item.id) ? { coreMembership: core.get(item.id)! } : {}),
      })),
    };
  })();
}
