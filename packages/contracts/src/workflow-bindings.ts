/** Stable identities for optional workflow semantics. Entry requirements remain authoritative. */
export const WORKFLOW_STATUS_ROLES = ["review", "queue", "rework"] as const;
export type WorkflowStatusRole = (typeof WORKFLOW_STATUS_ROLES)[number];
export type WorkflowStatusBindings = Record<WorkflowStatusRole, string | null>;
export interface WorkflowSectionBinding {
  /** Stable section identity, independent of its heading. */
  id: string;
  fieldId: string | null;
  /** Legacy Markdown aliases; field bindings take precedence. */
  headings: string[];
  placeholder: string | null;
}
export interface WorkflowTypeBindings {
  feature: boolean;
  bugTypeId: string | null;
  goalTypeId: string | null;
  causeLinkTypeId: string | null;
  review: { fieldId: string; requiredOptionId: string; skippedOptionId: string } | null;
  decision: { fieldId: string; options: Record<"before_acceptance" | "later" | "wont_fix", string> } | null;
  severity: { fieldId: string; blockingOptionIds: string[] } | null;
  teamFieldId: string | null;
  streamsFieldId: string | null;
  reportSections: WorkflowSectionBinding[];
  evidenceSectionId: string | null;
  owner: {
    sources: ("assignees" | "customer" | "team_lead" | "none")[];
    teamKind: "design_guild" | "guild" | "feature_team";
    ambiguity: "first" | "empty";
  };
}
export function emptyWorkflowTypeBindings(): WorkflowTypeBindings {
  return {
    feature: false,
    bugTypeId: null,
    goalTypeId: null,
    causeLinkTypeId: null,
    review: null,
    decision: null,
    severity: null,
    teamFieldId: null,
    streamsFieldId: null,
    reportSections: [],
    evidenceSectionId: null,
    owner: { sources: [], teamKind: "guild", ambiguity: "empty" },
  };
}
export interface WorkflowBindingOptions {
  fields: {
    id: string;
    key: string;
    name: string;
    kind: string;
    dimensionSource?: string | undefined;
    options: { id: string; label: string }[];
  }[];
  types: { id: string; name: string }[];
  links: { id: string; name: string }[];
}
export interface WorkflowBindingsView {
  type: WorkflowTypeBindings;
  statuses: WorkflowStatusBindings;
  typeRevision: number;
  schemeRevision: number;
  schemeId: string;
  inherited: boolean;
  canEdit: boolean;
  options: WorkflowBindingOptions;
  /** Explicit missing references, never replaced by matching names. */
  problems: { field: string; message: string }[];
}
/** Safe projection used by shared local hints; server remains the final authority. */
export interface WorkflowReviewState {
  required: boolean;
  skipped: boolean;
}
