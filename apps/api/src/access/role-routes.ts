import type { FastifyInstance, FastifyRequest } from "fastify";
import { WORKING_RIGHTS, type RoleChange, type SpacePolicy } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth, requireSuperadmin } from "../auth/sessions.js";
import { idParams, nameSchema } from "../directory/common.js";
import { roleDirectory, type RoleDraft } from "./directory.js";

const id = { type: "string", minLength: 1, maxLength: 160 };
const list = { type: "array", maxItems: 256, items: id, uniqueItems: true };
const shape = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const space = shape({ spaceId: id });
const rights = shape(
  Object.fromEntries(
    WORKING_RIGHTS.map((right) => [
      right,
      {
        type: "array",
        minItems: 1,
        maxItems: 1,
        items: { type: "string", enum: ["all"] },
      },
    ]),
  ),
  ["view"],
);
const draft = { name: nameSchema, rights };
const assignTo = shape({ userId: id, expected: list });
const policy = { type: "string", enum: ["open", "pm", "direct"] };
const tags = ["access"];

function actor(request: FastifyRequest) {
  const auth = requireAuth(request);
  return auth.user.role === "superadmin" ? requireSuperadmin(request).user : auth.user;
}

export function registerRoleRoutes(app: FastifyInstance, db: Database) {
  const directory = roleDirectory(db);
  const base = "/api/v1/access/roles";
  app.get<{ Querystring: { userId: string } }>(
    base + "/eligible",
    { schema: { tags, querystring: shape({ userId: id }) } },
    async (request) => ({ items: await directory.eligible(actor(request), request.query.userId) }),
  );
  app.get<{ Querystring: { spaceId: string } }>(
    base,
    { schema: { tags, querystring: space } },
    async (request) => await directory.get(actor(request), request.query.spaceId),
  );

  app.put<{ Body: { changes: RoleChange[] } }>(
    base,
    {
      schema: {
        tags,
        body: shape({
          changes: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: shape({ spaceId: id, userId: id, expected: list, roleIds: list }),
          },
        }),
      },
    },
    async (request, reply) => {
      await directory.apply(actor(request), request.body.changes);
      return reply.code(204).send();
    },
  );
  app.post<{ Body: RoleDraft & { spaceId: string; assignTo?: { userId: string; expected: string[] } } }>(
    base + "/profiles",
    { schema: { tags, body: shape({ spaceId: id, ...draft, assignTo }, ["spaceId", "name", "rights"]) } },
    async (request, reply) => {
      const roleId = await directory.design(
        actor(request),
        request.body.spaceId,
        null,
        request.body,
        undefined,
        request.body.assignTo,
      );
      return reply.code(201).send({ id: roleId });
    },
  );
  app.patch<{ Body: RoleDraft & { spaceId: string; expected: RoleDraft }; Params: { id: string } }>(
    base + "/profiles/:id",
    {
      schema: { tags, params: idParams, body: shape({ spaceId: id, ...draft, expected: shape(draft) }) },
    },
    async (request, reply) => {
      await directory.design(
        actor(request),
        request.body.spaceId,
        request.params.id,
        request.body,
        request.body.expected,
      );
      return reply.code(204).send();
    },
  );
  app.delete<{ Querystring: { spaceId: string }; Params: { id: string } }>(
    base + "/profiles/:id",
    {
      schema: { tags, params: idParams, querystring: space },
    },
    async (request, reply) => {
      await directory.design(actor(request), request.query.spaceId, request.params.id);
      return reply.code(204).send();
    },
  );
  app.put<{ Body: { userId: string; expected: boolean; enabled: boolean } }>(
    base + "/administrator",
    {
      schema: { tags, body: shape({ userId: id, expected: { type: "boolean" }, enabled: { type: "boolean" } }) },
    },
    async (request, reply) => {
      const { userId, expected, enabled } = request.body;
      await directory.setAdministrator(requireSuperadmin(request).user, userId, expected, enabled);
      return reply.code(204).send();
    },
  );
  app.put<{ Body: { spaceId: string; expected: boolean; enabled: boolean } }>(
    base + "/pm-claim",
    { schema: { tags, body: shape({ spaceId: id, expected: { type: "boolean" }, enabled: { type: "boolean" } }) } },
    async (request, reply) => {
      const { spaceId, expected, enabled } = request.body;
      await directory.setPmClaim(actor(request), spaceId, expected, enabled);
      return reply.code(204).send();
    },
  );
  app.put<{ Body: { spaceId: string; policy: SpacePolicy; expected?: SpacePolicy } }>(
    base + "/policy",
    {
      schema: { tags, body: shape({ spaceId: id, policy, expected: policy }, ["spaceId", "policy"]) },
    },
    async (request, reply) => {
      const { spaceId, policy, expected } = request.body;
      await directory.setPolicy(requireSuperadmin(request).user, spaceId, policy, expected);
      return reply.code(204).send();
    },
  );
}
