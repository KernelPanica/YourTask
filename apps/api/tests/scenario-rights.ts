import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import type { ProfileRights } from "@yourtask/contracts";
import { csrf, type Client } from "./helpers.js";

/** Grant only the rights needed by a scenario, within its test space. */
export async function grantScenarioRights(admin: Client, user: Client, spaceId: string, rights: ProfileRights) {
  const userId = (await user.request("GET", "/api/v1/me")).json().user.id;
  const headers = await csrf(admin);
  const profile = await admin.request("POST", "/api/v1/access/profiles", { name: "Scenario rights", rights }, headers);
  expect(profile.statusCode, profile.body).toBe(201);
  const grant = await admin.request(
    "POST",
    "/api/v1/access/grants",
    {
      subject: { kind: "person", id: userId },
      place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
      profileId: profile.json().id,
    },
    headers,
  );
  expect(grant.statusCode, grant.body).toBe(201);
  return grant.json().id as string;
}

/** A deliberate existing project reader. A login alone never grants project access. */
export async function makeReader(app: FastifyInstance, person: Client | string, spaceId = "space-production") {
  const id = typeof person === "string" ? person : (await person.request("GET", "/api/v1/me")).json().user.id;
  await app.db
    .prepare(
      "DELETE FROM access_grants WHERE subject_kind='person' AND subject_id=? AND space_id=? AND profile_id='profile-member'",
    )
    .run(id, spaceId);
  await app.db
    .prepare(
      `INSERT INTO access_grants (id,subject_kind,subject_id,space_id,profile_id,is_test,created_at)
    SELECT ?,'person',id,?,'profile-reader',is_test,1 FROM users WHERE id=?`,
    )
    .run("reader-" + spaceId + "-" + id, spaceId, id);
}
