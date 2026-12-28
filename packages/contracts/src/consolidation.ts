export const CONSOLIDATION_SELECTION_LIMIT = 200;
import type { ArchiveReason } from "./tickets.js";
import type { BulkEditInput } from "./notifications.js";
export type ConsolidationCommand = {
  selection: {
    keys?: string[];
    query?: string;
    excludeKeys?: string[];
    sourceSpaceIds?: string[];
    includeDescendants: boolean;
    expectedDigest?: string;
  };
  action:
    | { kind: "transfer"; targetSpaceId: string; statusMap: Record<string, string>; reason: string }
    | { kind: "merge"; groups: { masterKey: string; duplicateKeys: string[] }[]; preserveAllSourceContent: boolean }
    | { kind: "clone"; children: boolean; links: boolean }
    | {
        kind: "edit";
        patch: Omit<BulkEditInput, "keys" | "versions">;
        statusTargets?: { keys: string[]; status: string; outcome?: string }[];
        dates?: { startDate?: string | null; endDate?: string | null };
        tags?: string[];
      }
    | { kind: "parents"; mode: "replace" | "add" | "remove"; parentKey: string | null }
    | { kind: "archive"; reason: ArchiveReason }
    | { kind: "unarchive" }
    | { kind: "trash"; children: "keep" | "delete" | "grandparent" | "relink"; targetKey?: string }
    | { kind: "restore" };
};

/** An atomic outcome never labels uncommitted earlier rows as successful. */
export interface ConsolidationPackageResult {
  atomic: true;
  phase: "preview" | "confirm" | "undo";
  outcome: "previewed" | "applied" | "undone" | "rejected";
  rows: {
    key: string;
    state: "previewed" | "applied" | "undone" | "not_applied" | "not_undone";
    conflict?: { code: string; fields: string[] };
  }[];
  /** User-provided exclusions only; this list does not assert existence or visibility. */
  excludedKeys: string[];
  conflicts: { code: string; key?: string; fields: string[] }[];
}

export function atomicPackageResult(
  input: Pick<ConsolidationPackageResult, "phase" | "outcome"> & {
    keys: string[];
    excludedKeys?: string[];
    conflicts?: ConsolidationPackageResult["conflicts"];
  },
): ConsolidationPackageResult {
  const conflicts = input.conflicts ?? [];
  return {
    atomic: true,
    phase: input.phase,
    outcome: input.outcome,
    rows: [...new Set(input.keys)].map((key) => {
      const conflict = conflicts.find((item) => item.key === key);
      return {
        key,
        state: input.outcome === "rejected" ? (input.phase === "undo" ? "not_undone" : "not_applied") : input.outcome,
        ...(conflict ? { conflict: { code: conflict.code, fields: conflict.fields } } : {}),
      };
    }),
    excludedKeys: [...new Set((input.excludedKeys ?? []).map((key) => key.toUpperCase()))],
    conflicts,
  };
}
