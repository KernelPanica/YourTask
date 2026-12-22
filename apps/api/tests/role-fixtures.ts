import type { AccessGrant } from "@yourtask/contracts";
import { expect } from "vitest";
import { csrf, type Client } from "./helpers.js";

export async function grantManagement(
  admin: Client,
  personId: string,
  profileId: "profile-team-pm" | "profile-guild-lead",
  spaceId = "space-production",
) {
  const grant = await admin.request(
    "POST",
    "/api/v1/access/grants",
    {
      subject: { kind: "person", id: personId },
      place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
      profileId,
    },
    await csrf(admin),
  );
  expect(grant.statusCode, grant.body).toBe(201);
  return grant.json<AccessGrant>().id;
}

/** Find migrated grants by their scope. Import-generated IDs are intentionally opaque. */
export async function revokeManagement(
  admin: Client,
  personId: string,
  profileId: "profile-team-pm" | "profile-guild-lead",
  spaceId?: string,
) {
  const grants = (await admin.request("GET", "/api/v1/access/grants")).json<{ items: AccessGrant[] }>().items;
  const matching = grants.filter(
    (g) =>
      g.subject.kind === "person" &&
      g.subject.id === personId &&
      g.profileId === profileId &&
      (!spaceId || g.place.spaceId === spaceId),
  );
  expect(matching.length).toBeGreaterThan(0);
  for (const grant of matching) {
    const removed = await admin.request("DELETE", `/api/v1/access/grants/${grant.id}`, undefined, await csrf(admin));
    expect(removed.statusCode, removed.body).toBe(204);
  }
}
