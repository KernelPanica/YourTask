import type { PersonRef, Ticket } from "./index.js";

export const BUG_DECISIONS = ["before_acceptance", "later", "wont_fix"] as const;
export type BugDecision = (typeof BUG_DECISIONS)[number];
export type FixState = "waiting_fix" | "waiting_review";
export interface ReworkBug {
  ticket: Ticket;
  featureAssignees: PersonRef[];
  statusName: string;
  feature: { id: string; key: string; title: string };
  decision: BugDecision | null;
  foundIn: "test" | "after_done";
  reworkRounds: number;
  fixState: FixState;
  suggestedDecision: BugDecision | null;
  canDecide: boolean;
  canFix: boolean;
  canReject: boolean;
  canClose: boolean;
}
export interface ReworkView {
  severityOptions?: { id: string; label: string }[];
  feature: { id: string; key: string; title: string; version: number };
  owner: PersonRef | null;
  owners?: PersonRef[];
  bugs: ReworkBug[];
  counts: { undecided: number; rework: number; known: number };
  canReport: boolean;
  canSetOwner: boolean;
}
