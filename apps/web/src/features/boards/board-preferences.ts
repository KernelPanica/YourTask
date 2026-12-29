import {
  CARD_DENSITIES,
  DETAIL_LEVELS,
  isBoardLanes,
  type BoardPrefs,
  type CardDensity,
  type DetailLevel,
} from "@yourtask/contracts";

/** Состояние доски в адресе (R-2.18): по ссылке другой видит то же самое в пределах своих прав. */
export function readUrl(prefs: BoardPrefs, params: URLSearchParams): BoardPrefs {
  const detail = Number(params.get("detail"));
  const lanes = params.get("lanes");
  const density = params.get("density");
  const off = params.get("off");
  const collapsed = params.get("collapsed");
  const expanded = params.get("expanded");
  const hidden = params.get("hide");
  const on = params.get("on");
  const lanesCollapsed = params.get("lc");
  const bugsSeparate = params.get("bugs");
  const hideEmpty = params.get("hideEmpty");
  return {
    ...prefs,
    ...((DETAIL_LEVELS as readonly number[]).includes(detail) ? { detail: detail as DetailLevel } : {}),
    ...(lanes && isBoardLanes(lanes) ? { lanes } : {}),
    ...(density && (CARD_DENSITIES as readonly string[]).includes(density) ? { density: density as CardDensity } : {}),
    ...(off !== null ? { chipsOff: off ? off.split(",") : [] } : {}),
    ...(collapsed !== null ? { collapsed: collapsed ? collapsed.split(",") : [] } : {}),
    ...(expanded !== null ? { expanded: expanded ? expanded.split(",") : [] } : {}),
    ...(hidden !== null ? { hiddenLevels: hidden ? hidden.split(",").map(Number).filter(Boolean) : [] } : {}),
    ...(on !== null ? { tqlOn: on ? on.split(",") : [] } : {}),
    ...(lanesCollapsed !== null ? { lanesCollapsed: lanesCollapsed ? lanesCollapsed.split(",") : [] } : {}),
    ...(bugsSeparate !== null ? { bugsSeparate: bugsSeparate === "1" } : {}),
    ...(hideEmpty === "1" || hideEmpty === "0" ? { hideEmptyColumns: hideEmpty === "1" } : {}),
  };
}

export function writeUrl(params: URLSearchParams, prefs: BoardPrefs) {
  const next = new URLSearchParams(params);
  next.set("detail", String(prefs.detail));
  next.set("density", prefs.density);
  if (prefs.lanes) next.set("lanes", prefs.lanes);
  else next.delete("lanes");
  next.set("off", prefs.chipsOff.join(","));
  next.set("collapsed", prefs.collapsed.join(","));
  next.set("expanded", (prefs.expanded ?? []).join(","));
  next.set("hide", prefs.hiddenLevels.join(","));
  next.set("on", prefs.tqlOn.join(","));
  next.set("lc", prefs.lanesCollapsed.join(","));
  next.set("bugs", prefs.bugsSeparate ? "1" : "0");
  next.set("hideEmpty", prefs.hideEmptyColumns ? "1" : "0");
  return next;
}
