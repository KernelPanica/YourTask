import type { FastifyPluginAsync } from "fastify";
import { readDelegationPublicKey, yourSpaceProfileViewerSubject } from "../auth/delegation.js";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { listYourDashPeople } from "./yourdash-people.js";

/** Profile-only admin visibility; the YourDash directory scope remains unchanged. */
async function superadminProfileOrg(db: Database, subject: string) {
  const person = (await db
    .prepare(
      `SELECT id, wip_limit AS "wipLimit" FROM users WHERE yourspace_subject = ?
     AND trim(yourspace_subject) <> '' AND is_test = 0 AND deactivated_at IS NULL`,
    )
    .get(subject)) as { id: string; wipLimit: number | null } | undefined;
  if (!person) return null;
  const groups = async (
    table: "feature_teams" | "guilds",
    members: "feature_team_members" | "guild_members",
    column: "team_id" | "guild_id",
    head: "pm_id" | "lead_id",
  ) =>
    (await db
      .prepare(
        `SELECT g.id, g.name FROM ${table} g WHERE g.is_test = 0 AND
     (g.${head} = ? OR EXISTS (SELECT 1 FROM ${members} m WHERE m.${column} = g.id AND m.user_id = ?))
     ORDER BY lower(g.name), g.id`,
      )
      .all(person.id, person.id)) as { id: string; name: string }[];
  return {
    ...person,
    teams: await groups("feature_teams", "feature_team_members", "team_id", "pm_id"),
    guilds: await groups("guilds", "guild_members", "guild_id", "lead_id"),
  };
}

/** Keep viewer role, organization projection and PM membership checks in one snapshot. */
export async function yourSpaceProfileOrg(db: Database, viewerSubject: string, subject: string) {
  return await db.transaction(async () => {
    const viewer = (await db
      .prepare(
        `SELECT role FROM users WHERE yourspace_subject = ? AND trim(yourspace_subject) <> ''
       AND is_test = 0 AND deactivated_at IS NULL`,
      )
      .get(viewerSubject)) as { role: string } | undefined;
    if (!viewer) return null;
    const target =
      viewer.role === "superadmin"
        ? await superadminProfileOrg(db, subject)
        : (await listYourDashPeople(db, viewerSubject, "current"))?.items.find((person) => person.subject === subject);
    if (!target) return null;
    const managesFeatureTeam = Boolean(
      await db
        .prepare(
          `SELECT 1 FROM feature_team_members m
       JOIN feature_teams t ON t.id = m.team_id AND t.is_test = 0
       JOIN users viewer ON viewer.id = t.pm_id
       WHERE m.user_id = ? AND viewer.yourspace_subject = ?
       AND viewer.is_test = 0 AND viewer.deactivated_at IS NULL LIMIT 1`,
        )
        .get(target.id, viewerSubject),
    );
    return { guilds: target.guilds, teams: target.teams, wipLimit: target.wipLimit, managesFeatureTeam };
  })();
}

const groupSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "name"],
  properties: { id: { type: "string" }, name: { type: "string" } },
} as const;

export const yourSpaceProfileOrgRoutes: FastifyPluginAsync<{ db: Database; publicKey: string }> = async (
  app,
  { db, publicKey },
) => {
  const key = publicKey ? readDelegationPublicKey(publicKey) : null;
  app.get<{ Params: { subject: string } }>(
    "/api/v1/integrations/yourspace/people/:subject/org",
    {
      schema: {
        tags: ["integrations"],
        summary: "Current organization visible to the delegated YourSpace profile viewer",
        security: [{ yourSpaceProfileDelegation: [] }],
        params: {
          type: "object",
          required: ["subject"],
          properties: {
            subject: { type: "string", minLength: 1, maxLength: 255, pattern: "^[!-~]+$" },
          },
        },
        response: {
          200: {
            type: "object",
            additionalProperties: false,
            required: ["guilds", "teams", "managesFeatureTeam"],
            properties: {
              guilds: { type: "array", items: groupSchema },
              teams: { type: "array", items: groupSchema },
              wipLimit: { type: ["integer", "null"] },
              managesFeatureTeam: { type: "boolean" },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!key) throw new AppError(503, "integration_unavailable", "YourSpace profile delegation is not configured");
      const viewerSubject = yourSpaceProfileViewerSubject(request.headers.authorization, key, request.params.subject);
      if (!viewerSubject) {
        reply.header("WWW-Authenticate", 'Bearer realm="YourSpace profile"');
        throw new AppError(401, "unauthenticated", "A valid YourSpace profile delegation assertion is required");
      }
      const result = await yourSpaceProfileOrg(db, viewerSubject, request.params.subject);
      if (!result) throw new AppError(404, "not_found", "Profile organization not found");
      return result;
    },
  );
};
