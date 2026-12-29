import {
  starterZones,
  UNMAPPED_ZONE,
  type BoardZone,
  type BoardZoneInput,
  type ZoneStatusList,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

/** Use the same effective schemes for the editor and for migrations, including space overrides. */
export async function loadZoneStatusCatalog(
  db: Database,
  spaceId: string | null,
  includeTest: boolean,
): Promise<ZoneStatusList[]> {
  const rows = (await db
    .prepare(
      `
        SELECT t.id AS type_id, t.name AS type_name, s.id AS status_id, s.name AS status_name
        FROM ticket_types t
        LEFT JOIN status_schemes base ON base.type_id = t.id AND base.space_id IS NULL
        LEFT JOIN status_schemes own ON own.type_id = t.id AND own.space_id = ?
        JOIN scheme_statuses s ON s.scheme_id = COALESCE(own.id, base.id)
        WHERE t.is_test = 0 OR ? = 1
        ORDER BY t.is_system DESC, t.created_at, t.id, s.position
      `,
    )
    .all(spaceId, includeTest ? 1 : 0)) as {
    type_id: string;
    type_name: string;
    status_id: string;
    status_name: string;
  }[];
  const result = new Map<string, ZoneStatusList>();
  for (const row of rows) {
    const entry = result.get(row.type_id) ?? {
      typeId: row.type_id,
      typeName: row.type_name,
      statuses: [] as string[],
      statusIds: [] as string[],
    };
    entry.statuses.push(row.status_name);
    entry.statusIds!.push(row.status_id);
    result.set(row.type_id, entry);
  }
  return [...result.values()];
}

/** Freeze the effective scheme membership, keeping the visible column order. */
export function bindBoardZones(
  input: BoardZone[],
  catalog: ZoneStatusList[],
  personal = false,
  stored: readonly BoardZone[] = [],
) {
  const aliases = new Map<string, { typeId: string; name: string }>();
  const available = new Map<string, string[]>();
  const known = new Set<string>();
  for (const type of catalog)
    type.statuses.forEach((name, index) => {
      const id = type.statusIds?.[index];
      if (!id) return;
      known.add(id);
      if (personal) aliases.set(id, { typeId: type.typeId, name });
      available.set(name, [...(available.get(name) ?? []), id]);
    });
  // A personal board can include overrides whose names did not follow a base rename.
  // Reuse only server-stored aliases, keyed by status ID, never by the new row order.
  if (personal) {
    for (const zone of stored)
      for (const binding of zone.bindings ?? [])
        binding.ids.forEach((id, i) => {
          const alias = binding.personal?.[i];
          // A template can include a space-only status without a default equivalent.
          // Only previously verified, server-stored aliases can retain such an ID.
          if (alias && (!known.has(id) || aliases.get(id)?.typeId === alias.typeId)) {
            aliases.set(id, alias);
            known.add(id);
          }
        });
  }
  const used = new Set<string>();
  return input.map((zone) => {
    const bindings = zone.statuses.flatMap((label) => {
      const explicit = zone.bindings?.filter((binding) => binding.label === label) ?? [];
      if (explicit.length > 1) throw new AppError(400, "validation_failed", "Duplicate column binding");
      const ids = explicit[0]?.ids ?? available.get(label) ?? [];
      for (const id of ids) {
        if (!known.has(id) || used.has(id))
          throw new AppError(400, "validation_failed", "Choose each available status in only one column");
        used.add(id);
      }
      if (!ids.length) return [];
      const groupLabel = explicit[0]?.groupLabel?.trim();
      return [
        {
          label,
          ids,
          ...(groupLabel && groupLabel !== label ? { groupLabel } : {}),
          ...(personal ? { personal: ids.map((id) => aliases.get(id)!) } : {}),
        },
      ];
    });
    return { ...zone, bindings };
  });
}

export interface TemplateStatus {
  id: string;
  typeId: string;
  name: string;
}
export function templateStatuses(
  zones: BoardZone[],
  catalog: Pick<ZoneStatusList, "typeId" | "statuses" | "statusIds">[],
): TemplateStatus[] {
  const ids = new Set(zones.flatMap((zone) => zone.bindings?.flatMap((binding) => binding.ids) ?? []));
  return catalog.flatMap((type) =>
    (type.statusIds ?? []).flatMap((id, i) =>
      ids.has(id) ? [{ id, typeId: type.typeId, name: type.statuses[i]! }] : [],
    ),
  );
}

/** A copied workflow has fresh status IDs. Match by type and status, never by column position or caption. */
export function copyBoardZones(
  zones: BoardZone[],
  source: Pick<ZoneStatusList, "typeId" | "statuses" | "statusIds">[],
  target: ZoneStatusList[],
  personal = false,
  captured?: TemplateStatus[],
) {
  // Captured type/name pairs outlive source workflow resets. A personal board can
  // additionally retain a space-only ID while it still exists in the source.
  const current = templateStatuses(zones, source);
  const liveIds = new Set(current.map((s) => s.id));
  const sources = new Map((captured ?? current).map(({ id, typeId, name }) => [id, { typeId, name }]));
  const equivalents = new Map<string, string>();
  const targets = new Set<string>();
  for (const type of target) {
    type.statusIds?.forEach((id, i) => {
      targets.add(id);
      equivalents.set(JSON.stringify([type.typeId, type.statuses[i]]), id);
    });
  }
  const copied = zones.map((zone) => ({
    ...zone,
    bindings: (zone.bindings ?? []).flatMap(({ label, groupLabel, ids }) => {
      const mapped: string[] = [];
      const aliases: { typeId: string; name: string }[] = [];
      for (const id of ids) {
        const status = sources.get(id);
        if (!status) continue;
        const match = targets.has(id) ? id : equivalents.get(JSON.stringify([status.typeId, status.name]));
        if (!match && !(personal && liveIds.has(id))) continue;
        mapped.push(match ?? id);
        aliases.push(status);
      }
      return mapped.length
        ? [{ label, ids: mapped, ...(groupLabel ? { groupLabel } : {}), ...(personal ? { personal: aliases } : {}) }]
        : [];
    }),
  }));
  return bindBoardZones(copied, target, personal, copied);
}

/**
 * A legacy board has one visual column per label. Bind all matching IDs together.
 * The short-lived v1 migration split every matching ID. It kept no provenance, so
 * only undo its exact, complete starter layout. Custom boards and manual splits
 * can be regrouped in the editor without losing order or scope.
 */
export function upgradeZoneColumns(zones: BoardZone[], catalog: ZoneStatusList[], personal = false): BoardZone[] {
  if (!zones.some((zone) => zone.bindings?.length)) return bindBoardZones(zones, catalog, personal);
  const starter = starterZones();
  if (zones.length !== starter.length) return zones;
  const grouped = bindBoardZones(starter, catalog, personal, zones);
  const types = new Map(catalog.flatMap((type) => (type.statusIds ?? []).map((id) => [id, type.typeName] as const)));
  for (const [i, zone] of zones.entries()) {
    const expected = grouped[i]!;
    if (zone.id !== expected.id || zone.parentId !== expected.parentId || zone.position !== expected.position)
      return zones;
    const bindings = new Map(zone.bindings?.map((b) => [b.label, b]));
    let at = 0;
    for (const label of expected.statuses) {
      const ids = expected.bindings.find((b) => b.label === label)?.ids ?? [];
      if (ids.length === 0) {
        if (zone.statuses[at++] !== label || bindings.has(label)) return zones;
        continue;
      }
      for (const id of ids) {
        const name = ids.length === 1 ? label : label + " · " + types.get(id)!.slice(0, 43);
        const binding = bindings.get(name);
        if (zone.statuses[at++] !== name || binding?.groupLabel || binding?.ids.length !== 1 || binding.ids[0] !== id)
          return zones;
      }
    }
    if (at !== zone.statuses.length) return zones;
  }
  return zones.map((zone, i) => ({ ...zone, statuses: grouped[i]!.statuses, bindings: grouped[i]!.bindings }));
}

/** One atomic migration on both stores. Mark v1 too so an older binary cannot split a new board on rollback. */
export async function upgradeStoredColumns(db: Database) {
  await db.transaction(async () => {
    // Share the schema migrator's lock. Concurrent first starts must not race on the marker table.
    if (db.dialect === "postgres") await db.exec("SELECT pg_advisory_xact_lock(1498696531, 1413567307)");
    await db.exec("CREATE TABLE IF NOT EXISTS task_data_upgrades (id TEXT PRIMARY KEY)");
    const locked = await db
      .prepare("INSERT INTO task_data_upgrades(id) VALUES('board-columns-v2') ON CONFLICT DO NOTHING")
      .run();
    if (!locked.changes) return;
    const firstUpgrade = (
      await db.prepare("INSERT INTO task_data_upgrades(id) VALUES('board-columns-v1') ON CONFLICT DO NOTHING").run()
    ).changes;
    const rows = (await db.prepare("SELECT id,space_id,is_test,zones FROM boards").all()) as {
      id: string;
      space_id: string | null;
      is_test: number;
      zones: string;
    }[];
    const cache = new Map<string, ZoneStatusList[]>();
    for (const row of rows) {
      const zones = JSON.parse(row.zones) as BoardZone[];
      if (firstUpgrade && zones.some((zone) => zone.bindings?.length)) continue;
      const key = JSON.stringify([row.space_id, row.is_test]);
      let catalog = cache.get(key);
      if (!catalog) {
        catalog = await loadZoneStatusCatalog(db, row.space_id, Boolean(row.is_test));
        cache.set(key, catalog);
      }
      const updated = upgradeZoneColumns(zones, catalog, row.space_id === null);
      if (updated === zones) continue;
      const changed = await db
        .prepare("UPDATE boards SET zones=? WHERE id=? AND zones=?")
        .run(JSON.stringify(updated), row.id, row.zones);
      if (!changed.changes) throw new Error("Board changed during column migration");
    }
  })();
}

export async function preserveBoardColumns(
  db: Database,
  spaceId: string | null,
  typeId: string,
  replacement: Map<string, string | null>,
) {
  const boards = (await db
    .prepare(
      `SELECT id,space_id,zones FROM boards WHERE ${
        spaceId === null
          ? "space_id IS NULL OR NOT EXISTS (SELECT 1 FROM status_schemes sc WHERE sc.type_id=? AND sc.space_id=boards.space_id)"
          : "space_id=?"
      }`,
    )
    .all(spaceId ?? typeId)) as { id: string; space_id: string | null; zones: string }[];
  const cache = new Map<string | null, Map<string, string[]>>();
  for (const board of boards) {
    const zones = JSON.parse(board.zones) as BoardZone[];
    let index = cache.get(board.space_id);
    if (!index) {
      index = new Map();
      const rows = (await db
        .prepare(
          `SELECT s.id,s.name FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id
      JOIN ticket_types ty ON ty.id=sc.type_id WHERE (sc.space_id=? OR
      (sc.space_id IS NULL AND NOT EXISTS(SELECT 1 FROM status_schemes own WHERE own.type_id=sc.type_id AND own.space_id=? AND EXISTS (SELECT 1 FROM scheme_statuses z WHERE z.scheme_id=own.id))))
      AND ty.is_test=0`,
        )
        .all(board.space_id, board.space_id)) as { id: string; name: string }[];
      for (const row of rows) index.set(row.name, [...(index.get(row.name) ?? []), row.id]);
      cache.set(board.space_id, index);
    }
    for (const zone of zones) {
      const explicit = new Map(zone.bindings?.map((b) => [b.label, b]));
      const bindings = zone.statuses.flatMap((label) => {
        const binding = explicit.get(label);
        const prev = binding?.ids ?? index.get(label) ?? [];
        const ids = prev.flatMap((id) => {
          const next = replacement.has(id) ? replacement.get(id) : id;
          return next ? [next] : [];
        });
        const personal = binding?.personal?.filter((_, i) => replacement.get(prev[i]!) !== null);
        return ids.length ? [{ ...binding, label, ids, ...(personal ? { personal } : {}) }] : [];
      });
      if (bindings.length || zone.bindings) zone.bindings = bindings;
    }
    const next = JSON.stringify(zones);
    if (next !== board.zones)
      await db.prepare("UPDATE boards SET zones=? WHERE id=? AND zones=?").run(next, board.id, board.zones);
  }
}

/** Validate the entire zone tree before producing its ordered, normalized representation. */
export function normalizeBoardZones(input: readonly BoardZoneInput[]): BoardZone[] {
  const ids = new Set(input.map((zone) => zone.id));
  const errors: { field: string; message: string }[] = [];
  if (ids.size !== input.length) errors.push({ field: "zones", message: "zone ids repeat" });
  const owner = new Map<string, string>();
  input.forEach((zone, index) => {
    if (zone.color != null && !/^#[0-9a-f]{6}$/i.test(zone.color))
      errors.push({ field: `zones.${index}.color`, message: "expected #RRGGBB" });
    if (!zone.name.trim()) errors.push({ field: `zones.${index}.name`, message: "required" });
    if (zone.id === UNMAPPED_ZONE) errors.push({ field: `zones.${index}.id`, message: "reserved" });
    if (zone.parentId && !ids.has(zone.parentId)) {
      errors.push({ field: `zones.${index}.parentId`, message: "unknown parent" });
    }
    if (zone.wipLimit !== undefined && zone.wipLimit !== null && !(zone.wipLimit >= 1)) {
      errors.push({ field: `zones.${index}.wipLimit`, message: "1 or more" });
    }
    for (const status of zone.statuses) {
      const other = owner.get(status);
      if (other) errors.push({ field: `zones.${index}.statuses`, message: `«${status}» is already in ${other}` });
      owner.set(status, zone.name);
    }
  });
  const parentOf = new Map(input.map((zone) => [zone.id, zone.parentId]));
  for (const zone of input) {
    const seen = new Set<string>();
    let at: string | null | undefined = zone.id;
    while (at) {
      if (seen.has(at)) {
        errors.push({ field: "zones", message: `cycle at ${zone.name}` });
        break;
      }
      seen.add(at);
      at = parentOf.get(at) ?? null;
    }
  }
  if (errors.length) throw new AppError(400, "validation_failed", "The zone tree has errors", errors);
  return input.map((zone, index) => ({
    id: zone.id,
    ...(zone.bindings?.length ? { bindings: zone.bindings.filter((b) => zone.statuses.includes(b.label)) } : {}),
    ...(zone.color ? { color: zone.color.toLowerCase() } : {}),
    name: zone.name.trim(),
    parentId: zone.parentId,
    position: index,
    statuses: [...new Set(zone.statuses.map((status) => status.trim()).filter(Boolean))],
    wipLimit: zone.wipLimit ?? null,
  }));
}
