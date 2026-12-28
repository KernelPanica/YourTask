import { useState } from "react";
import { CONSOLIDATION_SELECTION_LIMIT, type ConsolidationCommand } from "@yourtask/contracts";
export type PackageSelection = ReturnType<typeof usePackageSelection>;
/** The context excludes page/view state, so page navigation cannot silently drop selections. */
export function usePackageSelection(context: string, query?: string) {
  const [stored, setStored] = useState<{ context: string; keys: string[]; all: boolean; excluded: string[] }>({
    context,
    keys: [],
    all: false,
    excluded: [],
  });
  const value = stored.context === context ? stored : { context, keys: [], all: false, excluded: [] };
  const update = (next: typeof value) => setStored({ ...next, context });
  const selected = (key: string) => (value.all ? !value.excluded.includes(key) : value.keys.includes(key));
  const toggle = (key: string) => {
    if (value.all) {
      if (selected(key) && value.excluded.length >= CONSOLIDATION_SELECTION_LIMIT) return;
      update({
        ...value,
        excluded: selected(key) ? [...value.excluded, key] : value.excluded.filter((k) => k !== key),
      });
    } else
      update({
        ...value,
        keys: selected(key)
          ? value.keys.filter((k) => k !== key)
          : value.keys.length < CONSOLIDATION_SELECTION_LIMIT
            ? [...value.keys, key]
            : value.keys,
      });
  };
  return {
    keys: value.keys,
    all: value.all,
    excluded: value.excluded,
    selected,
    maximum: CONSOLIDATION_SELECTION_LIMIT,
    selection: {
      ...(value.all && query !== undefined ? { query } : { keys: value.keys }),
      excludeKeys: value.excluded,
      includeDescendants: false,
    } satisfies ConsolidationCommand["selection"],
    clear: () => update({ context, keys: [], all: false, excluded: [] }),
    allMatching: () => {
      if (query !== undefined) update({ context, keys: [], all: true, excluded: [] });
    },
    selectPage: (keys: string[]) => {
      const unique = [...new Set(keys)];
      if (value.all) update({ ...value, excluded: value.excluded.filter((k) => !unique.includes(k)) });
      else {
        const next = [...new Set([...value.keys, ...unique])];
        if (next.length <= CONSOLIDATION_SELECTION_LIMIT) update({ ...value, keys: next });
      }
    },
    deselectPage: (keys: string[]) => {
      const page = new Set(keys);
      if (value.all) {
        const excluded = [...new Set([...value.excluded, ...keys])];
        if (excluded.length <= CONSOLIDATION_SELECTION_LIMIT) update({ ...value, excluded });
      } else update({ ...value, keys: value.keys.filter((key) => !page.has(key)) });
    },
    toggle,
  };
}
