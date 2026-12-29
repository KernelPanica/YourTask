import type { BoardZoneInput, StatusBindings } from "@yourtask/contracts";

export interface ZoneColumnStatus {
  id: string;
  name: string;
  typeId: string;
  type: string;
}

export interface ZoneColumnAction {
  kind: "split" | "merge";
  stage: string;
  labels: string[];
  types: string[];
}

function columnSources(zone: BoardZoneInput, label: string, catalog: ZoneColumnStatus[]) {
  const binding = zone.bindings?.find((item) => item.label === label);
  const sources = binding
    ? binding.ids.map((id) => catalog.find((status) => status.id === id))
    : catalog.filter((status) => status.name === label);
  return {
    binding,
    sources: sources.filter((status): status is ZoneColumnStatus => !!status),
    complete: sources.every(Boolean),
  };
}

/** Metadata is authoritative; legacy columns are related only by their bound catalog IDs. */
export function zoneColumnActions(zone: BoardZoneInput, catalog: ZoneColumnStatus[]): Map<string, ZoneColumnAction> {
  const actions = new Map<string, ZoneColumnAction>();
  const groups = new Map<string, string[]>();
  for (const label of zone.statuses) {
    const { binding, sources, complete } = columnSources(zone, label, catalog);
    const names = new Set(sources.map((source) => source.name));
    const stage = binding?.groupLabel ?? (complete && names.size === 1 ? sources[0]?.name : undefined);
    if (stage) groups.set(stage, [...(groups.get(stage) ?? []), label]);
    const types = [...new Set(sources.map((source) => source.typeId))];
    // Unknown IDs must never disappear as a side effect of a presentation change.
    if (complete && types.length > 1 && !binding?.personal?.some((source) => !types.includes(source.typeId))) {
      actions.set(label, {
        kind: "split",
        stage: binding?.groupLabel ?? label,
        labels: [label],
        types: [...new Set(sources.map((source) => source.type))],
      });
    }
  }
  for (const [stage, labels] of groups) {
    if (labels.length < 2) continue;
    const sources = labels.flatMap((label) => columnSources(zone, label, catalog).sources);
    if (new Set(sources.map((source) => source.typeId)).size < 2) continue;
    // One merge action per stage, at its first selected column.
    actions.set(labels[0]!, {
      kind: "merge",
      stage,
      labels,
      types: [...new Set(sources.map((source) => source.type))],
    });
  }
  return actions;
}

function uniqueLabel(base: string, occupied: Set<string>) {
  const stem = base.slice(0, 120);
  let label = stem;
  for (let suffix = 2; occupied.has(label); suffix++) {
    const tail = ` ${suffix}`;
    label = `${stem.slice(0, 120 - tail.length)}${tail}`;
  }
  occupied.add(label);
  return label;
}

export function changeZoneColumns(
  zone: BoardZoneInput,
  action: ZoneColumnAction,
  catalog: ZoneColumnStatus[],
  zones: BoardZoneInput[],
): Pick<BoardZoneInput, "statuses" | "bindings"> {
  const selected = new Set(action.labels);
  const occupied = new Set(
    zones.flatMap((item) => item.statuses.filter((label) => item !== zone || !selected.has(label))),
  );
  let replacements: StatusBindings;
  if (action.kind === "split") {
    const { binding, sources } = columnSources(zone, action.labels[0]!, catalog);
    const types = [...new Set(sources.map((source) => source.typeId))];
    replacements = types.map((typeId) => {
      const members = sources.filter((source) => source.typeId === typeId);
      const personal = binding?.personal?.filter((source) => source.typeId === typeId);
      const suffix = ` · ${members[0]!.type}`.slice(0, 119);
      return {
        label: uniqueLabel(`${action.labels[0]!.slice(0, 120 - suffix.length)}${suffix}`, occupied),
        ids: [...new Set(members.map((source) => source.id))],
        groupLabel: action.stage,
        ...(personal?.length ? { personal } : {}),
      };
    });
  } else {
    const sources = action.labels.map((label) => columnSources(zone, label, catalog));
    const personal = sources.flatMap(({ binding }) => binding?.personal ?? []);
    replacements = [
      {
        label: uniqueLabel(action.stage, occupied),
        ids: [
          ...new Set(sources.flatMap(({ binding, sources }) => binding?.ids ?? sources.map((source) => source.id))),
        ],
        ...(personal.length
          ? { personal: [...new Map(personal.map((source) => [JSON.stringify(source), source])).values()] }
          : {}),
      },
    ];
  }
  let inserted = false;
  const statuses = zone.statuses.flatMap((label) => {
    if (!selected.has(label)) return [label];
    if (inserted) return [];
    inserted = true;
    return replacements.map((binding) => binding.label);
  });
  return {
    statuses,
    bindings: [...(zone.bindings ?? []).filter((binding) => !selected.has(binding.label)), ...replacements],
  };
}

/** Do not offer a whole-name column when all its IDs already belong to split columns. */
export function availableZoneStatusNames(names: string[], zones: BoardZoneInput[], catalog: ZoneColumnStatus[]) {
  const bound = new Set(
    zones.flatMap((zone) =>
      (zone.bindings ?? [])
        .filter((binding) => zone.statuses.includes(binding.label))
        .flatMap((binding) => binding.ids),
    ),
  );
  return names.filter((name) => {
    const matches = catalog.filter((status) => status.name === name);
    return !matches.length || matches.some((status) => !bound.has(status.id));
  });
}

/** Adding a partly assigned stage must not reclaim IDs from its selected split columns. */
export function editZoneStatuses(
  zone: BoardZoneInput,
  statuses: string[],
  zones: BoardZoneInput[],
  catalog: ZoneColumnStatus[],
) {
  const bindings = (zone.bindings ?? []).filter((binding) => statuses.includes(binding.label));
  const bound = new Set(
    zones.flatMap((item) =>
      (item.bindings ?? [])
        .filter((binding) => (item === zone ? statuses : item.statuses).includes(binding.label))
        .flatMap((binding) => binding.ids),
    ),
  );
  for (const label of statuses) {
    if (zone.statuses.includes(label) || bindings.some((binding) => binding.label === label)) continue;
    const sources = catalog.filter((status) => status.name === label);
    const ids = sources.filter((status) => !bound.has(status.id)).map((status) => status.id);
    if (sources.length && ids.length < sources.length && ids.length) {
      bindings.push({ label, ids: [...new Set(ids)] });
      ids.forEach((id) => bound.add(id));
    }
  }
  return { statuses, ...(zone.bindings || bindings.length ? { bindings } : {}) };
}
