/** Dependencies remain attached by identity, but are unavailable while their space is deleted. */
export interface SpaceLifecycleReview {
  kind: "delete" | "restore";
  reason: string;
  dispositions: Record<string, "retain_inactive">;
  acknowledgeExternalReferences: boolean;
  resumeAutomations?: boolean;
}
export interface SpaceLifecycleInventory {
  space: { id: string; slug: string; name: string };
  state: "active" | "deleted";
  version: number;
  tickets: number;
  liveTickets: number;
  closedTickets: number;
  archivedTickets: number;
  trashedTickets: number;
  redirects: number;
  dependencies: { kind: string; count: number; resolution: "retain_inactive" }[];
  enabledAutomations: number;
  blockers: { code: string; count: number; remedy: string }[];
  externalBacklinksChecked: false;
  remoteDocumentsChecked?: false;
  referenceCoverage?: "registered_local_links_only";
  physicalDeletion: false;
  retainedIdentity: true;
}
export interface SpaceLifecyclePlan {
  id: string;
  kind: "delete" | "restore";
  inventory: SpaceLifecycleInventory;
  expiresAt: string;
  expectedName: string;
  expectedCount: number;
}
