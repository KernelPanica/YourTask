import type { GroupRef } from "./index.js";

/** Read-only directory projection for a YourDash viewer with a linked YourSpace account. */
export interface YourDashPerson {
  id: string;
  subject: string;
  name: string;
  wipLimit: number | null;
  teams: GroupRef[];
  guilds: GroupRef[];
}

export interface YourDashPeopleResponse {
  items: YourDashPerson[];
}
