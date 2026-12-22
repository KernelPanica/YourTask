import type { BoardPrefs } from "@yourtask/contracts";
import { useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { useSavePrefs } from "../../api/boards";
import { readUrl, writeUrl } from "./board-preferences";

/** Keeps rapid successive changes coherent while router navigation is pending. */
export function useBoardPreferences(boardId: string, defaults: BoardPrefs) {
  const [params, setParams] = useSearchParams();
  const prefs = useMemo(() => readUrl(defaults, params), [defaults, params]);
  const savePrefs = useSavePrefs(boardId);
  // Адрес меняется в переходе (startTransition), поэтому два быстрых клика подряд видели бы старое состояние:
  // копим последнее записанное и сбрасываем, когда адрес догнал.
  const pending = useRef<BoardPrefs | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [prefs]);
  const setPrefs = (patch: Partial<BoardPrefs>) => {
    const next = { ...(pending.current ?? prefs), ...patch };
    pending.current = next;
    savePrefs.mutate(next);
    setParams((current) => writeUrl(current, next), { replace: true });
  };

  const toggleZone = (zoneId: string, isCollapsed: boolean) => {
    const current = pending.current ?? prefs;
    setPrefs({
      collapsed: isCollapsed
        ? current.collapsed.filter((id) => id !== zoneId)
        : [...new Set([...current.collapsed, zoneId])],
      expanded: isCollapsed
        ? [...new Set([...(current.expanded ?? []), zoneId])]
        : (current.expanded ?? []).filter((id) => id !== zoneId),
    });
  };

  return { params, setParams, prefs, setPrefs, toggleZone };
}
