import type { GroupRef } from "./index.js";

/** Read-only directory projection for a YourDash viewer with a linked YourSpace account. */
export interface YourDashPerson {
  coreMembership?: CoreMembership;
  spaceMemberships?: CoreMembership[];
  active?: false;
  deactivatedAt?: string;
  id: string;
  subject: string;
  name: string;
  wipLimit: number | null;
  membership?: {
    coverageFrom: string;
    intervals: {
      kind: "team" | "guild";
      id: string;
      name: string;
      from: string;
      until: string | null;
      manages?: true;
    }[];
  };
  teams: GroupRef[];
  guilds: GroupRef[];
}

export interface YourDashPeopleResponse {
  items: YourDashPerson[];
}

/** A permitted source estimate; day ranges never imply scheduled dates. */
export interface TimelineEstimate {
  fieldId: string;
  fieldKey: string;
  label: string;
  kind: "rough" | "detailed";
  scaleId: string;
  scaleKey: string;
  scaleName: string;
  value: string | number;
  valueLabel: string;
  unit: string | null;
  minDays: number | null;
  maxDays: number | null;
}

/** Current explicit personal whole-space grants, used for every reporting period. */
export interface CoreMembership {
  spaceId: string;
  spaceName: string;
  current: boolean;
}
