import { requireActiveSpace } from "../spaces/lifecycle-state.js";
import {
  mergeRights,
  starterRights,
  roleRank,
  RIGHTS,
  WORKING_RIGHTS,
  type ProfileRights,
  type SpacePolicy,
  type SubjectKind,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

export type Issuer = "admin" | "pm" | "protected";
export interface PolicyGrant {
  subjectKind: SubjectKind;
  spaceId: string | null;
  branchId: string | null;
  fieldKey: string | null;
  fieldValue: string | null;
  rights: ProfileRights;
  issuedAs: Issuer;
  baseRank: number;
}
export interface Authority {
  rank: number;
  rights: ProfileRights;
  canDesign: boolean;
  canManage: boolean;
  limited: boolean;
  system: boolean;
}
export type Policies = ReadonlyMap<string, SpacePolicy>;

export async function readPolicies(db: Database) {
  const rows = (await db
    .prepare(
      "SELECT id,access_policy,pm_claim_unassigned FROM spaces WHERE access_policy <> 'open' OR pm_claim_unassigned=0",
    )
    .all()) as {
    id: string;
    access_policy: SpacePolicy;
    pm_claim_unassigned: number;
  }[];
  return {
    policies: new Map(rows.filter((row) => row.access_policy !== "open").map((row) => [row.id, row.access_policy])),
    claimDisabled: new Set(rows.filter((row) => !row.pm_claim_unassigned).map((row) => row.id)),
  };
}

export async function policyFor(db: Database, id: string) {
  await requireActiveSpace(db, id);
  const row = (await db.prepare("SELECT access_policy FROM spaces WHERE id=?").get(id)) as
    | { access_policy: SpacePolicy }
    | undefined;
  if (!row) throw new AppError(404, "not_found", "Space not found");
  return row.access_policy;
}

export function applies(grant: PolicyGrant, id: string, policy: SpacePolicy = "open") {
  if (grant.spaceId !== null && grant.spaceId !== id) return false;
  if (policy === "open") return true;
  if (grant.spaceId !== id || grant.subjectKind !== "person" || grant.issuedAs !== "protected") return false;
  return policy === "direct" || isManager(grant.rights);
}
export function wholeSpace(grant: PolicyGrant, id: string, policy?: SpacePolicy) {
  return applies(grant, id, policy) && grant.branchId === null && grant.fieldKey === null && grant.fieldValue === null;
}

function managesSpaceRoles(rights: ProfileRights) {
  return rights.grant?.includes("all") === true && rights.manage_roles?.includes("all") === true;
}

/** Describe the legacy capability of built-in profiles. Do not write it into grants. */
export function profileCapabilities(rights: ProfileRights, systemKey: string | null): ProfileRights {
  // The SSO-only superadmin already has all actions at runtime, even on an older database.
  if (systemKey === "superadmin") return starterRights("superadmin");
  if (
    systemKey !== null &&
    rights.archive === undefined &&
    rights.edit?.includes("all") &&
    rights.status?.includes("all") &&
    (rights.administer?.includes("all") || managesSpaceRoles(rights))
  )
    return { ...rights, archive: ["all"] };
  return rights;
}

/** Only a whole, applicable grant can confer administrative archive authority. */
export function archiveAuthority(grant: PolicyGrant, id: string, policy?: SpacePolicy) {
  return (
    wholeSpace(grant, id, policy) &&
    (isApplicationAdministrator(grant) || (grant.spaceId === id && managesSpaceRoles(grant.rights)))
  );
}

/** Global management is reserved for personal application administrators. */
export function managementFor(grants: readonly PolicyGrant[], system: boolean, spaceId: string, policy?: SpacePolicy) {
  return authority(
    grants.filter((g) => wholeSpace(g, spaceId, policy) && (g.spaceId === spaceId || isApplicationAdministrator(g))),
    system,
    policy,
  );
}
export function isManager(rights: ProfileRights) {
  return rights.delegate?.includes("all") === true && roleRank(rights) === 60;
}
function authority(grants: readonly PolicyGrant[], system: boolean, policy: SpacePolicy = "open"): Authority {
  const rights = system
    ? (Object.fromEntries(RIGHTS.map((r) => [r, ["all"]])) as ProfileRights)
    : mergeRights(grants.map((g) => g.rights));
  const rank = highestRank(grants, system);
  const canDesign = system || (policy === "open" && rights.manage_roles?.includes("all") === true);
  const canManage =
    system ||
    (policy === "open" && (rights.grant?.includes("all") === true || rights.delegate?.includes("all") === true));
  return { rank, rights, canManage, canDesign, limited: canManage && !system && rank < 70, system };
}
/** A profile describes capabilities. Only unfiltered grants contribute to the
 * space-wide display. Apply the same restrictions as the operation handlers. */
export function effectiveSpaceRights(
  grants: readonly PolicyGrant[],
  system: boolean,
  spaceId: string,
  policy: SpacePolicy = "open",
): ProfileRights {
  const relevant = grants.filter((g) => wholeSpace(g, spaceId, policy));
  const manager = managementFor(relevant, system, spaceId, policy);
  if (system) return manager.rights;
  const rights = mergeRights(relevant.map((g) => g.rights));
  if (
    rights.edit?.includes("all") &&
    rights.status?.includes("all") &&
    relevant.some((grant) => archiveAuthority(grant, spaceId, policy))
  )
    rights.archive = ["all"];
  for (const right of ["delegate", "grant", "manage_roles"] as const) {
    if (!manager.rights[right]?.includes("all") || policy !== "open") delete rights[right];
  }
  if (!relevant.some(isApplicationAdministrator)) delete rights.administer;
  if (!relevant.some(managesCatalogue)) delete rights.manage_types;
  return rights;
}

export function isApplicationAdministrator(g: PolicyGrant) {
  return (
    g.spaceId === null &&
    !g.branchId &&
    !g.fieldKey &&
    g.subjectKind === "person" &&
    g.rights.administer?.includes("all") === true
  );
}
export function managesCatalogue(g: PolicyGrant) {
  return (
    !g.branchId &&
    !g.fieldKey &&
    g.rights.manage_types?.includes("all") === true &&
    (g.spaceId !== null || isApplicationAdministrator(g))
  );
}
export function highestRank(grants: readonly PolicyGrant[], system: boolean) {
  return system ? 90 : grants.reduce((rank, g) => Math.max(rank, roleRank(g.rights, g.baseRank)), 0);
}

export function workingRights(rights: ProfileRights) {
  return (
    rights.view?.includes("all") === true &&
    Object.entries(rights).every(
      ([right, scopes]) => WORKING_RIGHTS.some((r) => r === right) && scopes.length === 1 && scopes[0] === "all",
    )
  );
}
export function mayAssign(actor: Authority, target: ProfileRights, baseRank: number, policy: SpacePolicy = "open") {
  if (!actor.canManage || roleRank(target, baseRank) >= actor.rank || target.administer?.length) return false;
  if (policy === "pm" && !isManager(target)) return false;
  if (actor.system) return true;
  if (policy !== "open" || (actor.limited && !workingRights(target))) return false;
  return RIGHTS.every((right) =>
    (target[right] ?? []).every(
      (scope) =>
        actor.rights[right]?.includes("all") ||
        actor.rights[right]?.includes(scope) ||
        // PMs can still delegate lower working roles in the space. Their own ticket actions stay team-scoped.
        (actor.limited && scope === "all" && actor.rights[right]?.includes("managed_team")),
    ),
  );
}

export function canChangePerson(actor: Authority, own: boolean, subjectRank: number) {
  return actor.canManage && !own && subjectRank < actor.rank;
}

export function issuer(actor: Authority, policy: SpacePolicy): Issuer {
  return policy !== "open" ? "protected" : actor.limited ? "pm" : "admin";
}
