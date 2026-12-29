import { filterSeries } from "../db/series.js";
import { jsonEach } from "../db/product-sql.js";
import { canSeeOverload } from "./audience.js";
import { zoneKeyResolver, type BoardZone, type Ticket, type WipBlocked } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { ABSENCE_TYPE_ID } from "../tickets/absence.js";
import { AppError } from "../errors.js";
import { historyService } from "../tickets/history.js";
import { ACTIVE_WIP, allLoads } from "./loads.js";
export { ACTIVE_WIP, LOAD_WIP, allLoads, overloadedPersonIds, workload } from "./loads.js";

const participants = (ticket: Ticket) =>
  new Set([
    ...ticket.people.assignees.map((x) => x.id),
    ...(ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : [])).map((person) => person.id),
  ]);

/** Called inside the ticket write transaction so a rejected change also rolls back people/history. */
export async function enforceWip(
  db: Database,
  viewer: UserRow,
  before: Ticket | null,
  after: Ticket,
  reason: string | undefined,
  matchBoard: (viewer: UserRow, query: string, spaceId: string) => Promise<string[]>,
) {
  if (reason !== undefined && !reason.trim())
    throw new AppError(400, "validation_failed", "Give a reason for overriding the WIP limit");
  if (after.archived || after.typeId === ABSENCE_TYPE_ID) return;
  const statuses = (await db
    .prepare("SELECT id, category, waiting, scheme_id FROM scheme_statuses WHERE id IN (?, ?)")
    .all(after.statusId, before?.statusId ?? after.statusId)) as {
    id: string;
    category: string;
    waiting: number;
    scheme_id: string;
  }[];
  const current = statuses.find((item) => item.id === after.statusId);
  if (current?.category === "done") return;
  const previous = statuses.find((item) => item.id === before?.statusId);
  const isActive = current?.category === "in_progress" && current.waiting === 0;
  const wasActive =
    before &&
    !before.archived &&
    before.typeId !== ABSENCE_TYPE_ID &&
    previous?.category === "in_progress" &&
    previous.waiting === 0;
  const moved = !before || before.spaceId !== after.spaceId || before.values.team !== after.values.team;
  const old = before && (wasActive || !isActive) ? participants(before) : new Set<string>();
  const added = [...participants(after)].filter((id) => !old.has(id) || moved);
  const changed = added.length > 0 || (isActive && (!wasActive || before?.statusId !== after.statusId || moved));
  if (!changed) return;
  const mode = await db
    .prepare(
      `SELECT 1 FROM spaces WHERE id=? AND wip_mode='block'
    UNION SELECT 1 FROM feature_teams WHERE id=? AND wip_mode='block'`,
    )
    .get(after.spaceId, typeof after.values.team === "string" ? after.values.team : "");
  if (!mode) return;
  const loads = await allLoads(db, viewer.isTest, Date.now(), added, "enforce");
  const people = loads
    .filter((x) => added.includes(x.person.id) && x.level === "over")
    .map((x) => ({ id: x.person.id, name: x.person.name, load: x.load, norm: x.norm }));
  const scheme = (await db
    .prepare(
      `SELECT sc.id,ty.name,sc.wip_limit FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id JOIN ticket_types ty ON ty.id=sc.type_id WHERE s.id=?`,
    )
    .get(after.statusId)) as { id: string; name: string; wip_limit: number | null };
  const previousScheme = previous?.scheme_id;
  const count = (
    (await db
      .prepare(
        `SELECT count(*) AS n FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id WHERE ${ACTIVE_WIP} AND s.scheme_id=? AND t.space_id=? AND (? = 1 OR t.is_test=0)`,
      )
      .get(scheme.id, after.spaceId, +viewer.isTest)) as { n: number }
  ).n;
  const schemeBlocked =
    isActive &&
    scheme.wip_limit !== null &&
    count > scheme.wip_limit &&
    (!wasActive || previousScheme !== scheme.id || moved)
      ? { name: scheme.name, count, limit: scheme.wip_limit }
      : null;
  let zoneBlocked: WipBlocked["zone"] = null;
  const boards = (await db
    .prepare("SELECT id,query,zones FROM boards WHERE space_id=? AND (? = 1 OR is_test=0)")
    .all(after.spaceId, +viewer.isTest)) as { id: string; query: string; zones: string }[];
  if (isActive && boards.length) {
    const internal = { ...viewer, role: "superadmin" } as UserRow;
    for (const board of boards) {
      const zones = JSON.parse(board.zones) as BoardZone[];
      if (!zones.some((x) => x.wipLimit !== null)) continue;
      const members = await matchBoard(internal, board.query, after.spaceId);
      if (!members.includes(after.id)) continue;
      const statusName = async (id: string) =>
        ((await db.prepare("SELECT name FROM scheme_statuses WHERE id=?").get(id)) as { name: string }).name;
      const keyOf = zoneKeyResolver(zones);
      const newName = keyOf(after.statusId, await statusName(after.statusId));
      const oldName = before ? keyOf(before.statusId, await statusName(before.statusId)) : null;
      for (const zone of zones) {
        if (zone.wipLimit === null) continue;
        const statuses = new Set(zone.statuses);
        const visit = (id: string) => {
          for (const child of zones.filter((x) => x.parentId === id)) {
            child.statuses.forEach((x) => statuses.add(x));
            visit(child.id);
          }
        };
        visit(zone.id);
        if (!statuses.has(newName) || (wasActive && !moved && oldName && statuses.has(oldName))) continue;
        const allBindings = zones.flatMap((z) => z.bindings ?? []);
        const ids = allBindings.filter((b) => statuses.has(b.label)).flatMap((b) => b.ids);
        for (const b of allBindings) statuses.delete(b.label);
        const n = (
          (await db
            .prepare(
              `SELECT count(*) AS n FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id
          JOIN ${jsonEach(db)}(?) j ON j.value=t.id WHERE ${ACTIVE_WIP} AND (s.name IN (SELECT value FROM ${jsonEach(db)}(?)) OR s.id IN (SELECT value FROM ${jsonEach(db)}(?)))`,
            )
            .get(JSON.stringify(members), JSON.stringify([...statuses]), JSON.stringify(ids))) as { n: number }
        ).n;
        if (n > zone.wipLimit) {
          zoneBlocked = { name: zone.name, count: n, limit: zone.wipLimit };
          break;
        }
      }
      if (zoneBlocked) break;
    }
  }
  if (!people.length && !schemeBlocked && !zoneBlocked) return;
  const canOverride = (await accessService(db).evaluate(viewer, after.id)).rights.has("wip_override");
  const details: WipBlocked = {
    people: canOverride
      ? people
      : await filterSeries(people, async (person) => await canSeeOverload(db, viewer, person.id)),
    scheme: canOverride ? schemeBlocked : null,
    zone: canOverride ? zoneBlocked : null,
    canOverride,
  };
  if (!reason || !canOverride)
    throw new AppError(
      409,
      "wip_blocked",
      "WIP limit exceeded. Reassign work or ask an administrator for a reasoned exception.",
      undefined,
      { wip: details },
    );
  await historyService(db).record(after.id, { id: viewer.id, name: viewer.name, source: "person" }, [
    { field: "wipOverride", from: null, to: { raw: reason.trim(), text: reason.trim() } },
  ]);
}
