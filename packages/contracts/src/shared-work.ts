import type { PersonRef, Ticket } from "./index.js";

export interface SharedTeam {
  id: string;
  name: string;
}
export interface SharedWorkView {
  ticket: Ticket;
  coordinator: PersonRef | null;
  manualTeamIds: string[];
  involvedTeams: SharedTeam[];
  /** Explicit participation is separate from involvement inferred from visible children. */
  explicitlyShared?: boolean;
  computedTeams?: SharedTeam[];
  parts: { ticket: Ticket; team: SharedTeam | null; statusName: string }[];
  canConfigure: boolean;
  canCreateParts: boolean;
}
