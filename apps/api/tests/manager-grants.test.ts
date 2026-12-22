import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

test("dynamic group heads cannot receive management profiles but retain working grants", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json().items;
  const spaceId = spaces.find((s: { slug: string }) => s.slug === "production").id;
  const profiles = (await admin.request("GET", "/api/v1/access/profiles")).json().items;
  expect(profiles.find((p: { key: string }) => p.key === "superadmin").baseRank).toBe(90);
  const headers = await csrf(admin);
  for (const kind of ["team_pm", "guild_lead"]) {
    for (const profileId of ["profile-team-pm", "profile-guild-lead"]) {
      const denied = await admin.request(
        "POST",
        "/api/v1/access/grants",
        {
          subject: { kind, id: null },
          place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
          profileId,
        },
        headers,
      );
      expect(denied.statusCode, denied.body).toBe(400);
      expect(denied.json().detail).toContain("directly to a person");
    }
    const working = await admin.request(
      "POST",
      "/api/v1/access/grants",
      {
        subject: { kind, id: null },
        place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
        profileId: "profile-member",
      },
      headers,
    );
    expect(working.statusCode, working.body).toBe(201);
  }
});
