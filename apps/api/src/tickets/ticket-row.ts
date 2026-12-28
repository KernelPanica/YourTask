import type { ArchiveReason, Priority, Progress, Visibility } from "@yourtask/contracts";

export interface TicketRow {
  review_policy: "any" | "all";
  description_sections: string;
  id: string;
  number: number;
  key: string;
  space_id: string;
  type_id: string;
  status_id: string;
  status_changed_at: number;
  outcome: string | null;
  title: string;
  description: string;
  checklist: string;
  field_values: string;
  priority: Priority;
  tags: string;
  start_date: string | null;
  end_date: string | null;
  blocked: number;
  blocked_reason: string | null;
  cancel_reason: string | null;
  archived_at: number | null;
  archive_reason: ArchiveReason | null;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
  visibility: Visibility | null;
  progress_done: number | null;
  progress_total: number | null;
  progress_percent: number | null;
  rollup_start: string | null;
  rollup_end: string | null;
  rollup_estimates: string;
  close_suggested: number;
  is_test: number;
  deleted_at: number | null;
  deleted_by: string | null;
  trash_batch_id: string | null;
  purged_at: number | null;
  legacy_number: string | null;
  history_incomplete: number;
  imported_estimate_review: number;
  imported_size: "S" | "M" | "L" | null;
  roadmap_group: string | null;
}

// Board and search pages do not need the full description, checklist or
// rollup payload of every ticket. Keep the SELECT and the row type in sync.
const summaryFields = [
  "field_values",
  "start_date",
  "end_date",
  "id",
  "key",
  "title",
  "space_id",
  "type_id",
  "status_id",
  "outcome",
  "priority",
  "blocked",
  "archived_at",
  "updated_at",
  "progress_done",
  "progress_total",
  "progress_percent",
] as const satisfies readonly (keyof TicketRow)[];
export type SummaryRow = Pick<TicketRow, (typeof summaryFields)[number]>;
export const SUMMARY_COLUMNS = summaryFields.map((field) => `t.${field}`).join(", ");

export const progressOf = (
  row: Pick<TicketRow, "progress_done" | "progress_total" | "progress_percent">,
): Progress | null =>
  row.progress_percent === null || row.progress_total === null
    ? null
    : { done: row.progress_done ?? 0, total: row.progress_total, percent: row.progress_percent };
