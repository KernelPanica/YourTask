import type { FastifyInstance, FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import type {
  ConfirmRelease,
  CreateProductSource,
  CreateProductStage,
  ProductDefinition,
  ProductUpdate,
  ProductSource,
} from "@yourtask/contracts";
import { releaseService } from "./releases.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { progressService, type OwnerCheck } from "./service.js";

const field = (maxLength = 128) => ({ type: "string", minLength: 1, maxLength });
const nullableId = { anyOf: [field(), { type: "null" }] };
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const definition = {
  name: field(140),
  metric: field(100),
  unit: field(32),
  target: field(28),
  progressMode: { enum: ["metric", "linked_work"] },
};
const definitionRequired = ["name", "metric", "unit", "target"];
const base = "/api/v1/tracked-products";
export const progressReceiver = "/api/v1/progress-events/";
interface Params {
  id: string;
}
export type ProductViewer = (
  request: FastifyRequest,
  reply: FastifyReply,
  write: boolean,
) => UserRow | Promise<UserRow>;

/** Browser and delegated management use the same schemas, services and status codes. */
export function registerProductManagement(
  app: FastifyInstance,
  options: { db: Database; keyPrefix: string; publicUrl: string; ownerCheck?: OwnerCheck | undefined },
  base: string,
  viewer: ProductViewer,
  catalogue = (user: UserRow) => progressService(options.db, options.keyPrefix).catalogue(user),
) {
  const service = progressService(options.db, options.keyPrefix, options.ownerCheck);
  const tags = ["product progress"];
  const releases = releaseService(options.db, options.keyPrefix, service);
  const releasePath = base + "/:id/stages/:stageId/release";
  type Stage = { id: string; stageId: string };
  const choice = { planTypeId: field(), previousStageId: field() };
  app.get<{ Params: Stage; Querystring: { planTypeId?: string; previousStageId?: string } }>(
    releasePath,
    { schema: { tags, querystring: object(choice, []) } },
    async (r, reply) => releases.inspect(await viewer(r, reply, false), r.params.id, r.params.stageId, r.query),
  );
  app.post<{ Params: Stage; Body: ConfirmRelease }>(
    releasePath,
    {
      schema: {
        tags,
        body: object(
          {
            ...choice,
            snapshot: field(64),
            excludedKeys: { type: "array", maxItems: 10000, uniqueItems: true, items: field() },
            statusId: field(),
            outcome: field(),
            eventId: field(120),
          },
          ["planTypeId", "snapshot", "excludedKeys", "statusId", "outcome", "eventId"],
        ),
      },
    },
    async (r, reply) => releases.publish(await viewer(r, reply, true), r.params.id, r.params.stageId, r.body),
  );
  app.get(base, { schema: { tags } }, async (r, reply) => catalogue(await viewer(r, reply, false)));
  app.post<{ Body: ProductDefinition & { spaceId: string } }>(
    base,
    { schema: { tags, body: object({ ...definition, spaceId: field() }, [...definitionRequired, "spaceId"]) } },
    async (r, reply) => {
      const result = await service.create(await viewer(r, reply, true), r.body.spaceId, r.body);
      return reply.code(201).send(result);
    },
  );
  app.get<{ Params: Params; Querystring: { before?: string; stage?: string; source?: string; entry?: string } }>(
    base + "/:id",
    { schema: { tags, querystring: object({ before: field(), stage: field(), source: field(), entry: field() }, []) } },
    async (r, reply) => service.overview(await viewer(r, reply, false), r.params.id, r.query.before, r.query),
  );
  app.patch<{ Params: Params; Body: ProductDefinition & { version: number } }>(
    base + "/:id",
    {
      schema: {
        tags,
        body: object({ ...definition, version: { type: "integer", minimum: 1 } }, [...definitionRequired, "version"]),
      },
    },
    async (r, reply) => service.update(await viewer(r, reply, true), r.params.id, r.body),
  );
  app.post<{ Params: Params; Body: CreateProductStage }>(
    base + "/:id/stages",
    {
      schema: {
        tags,
        body: object({ name: field(140), kind: { enum: ["stage", "release"] }, ticketKey: field() }, ["name", "kind"]),
      },
    },
    async (r, reply) => reply.code(201).send(await service.stage(await viewer(r, reply, true), r.params.id, r.body)),
  );
  app.post<{ Params: Params; Body: ProductUpdate }>(
    base + "/:id/entries",
    {
      schema: {
        tags,
        body: object(
          { eventId: field(200), stageId: nullableId, body: { type: "string", maxLength: 4000 }, value: field(28) },
          ["eventId", "body"],
        ),
      },
    },
    async (r, reply) => service.post(await viewer(r, reply, true), r.params.id, r.body),
  );
  app.post<{ Params: Params; Body: CreateProductSource }>(
    base + "/:id/sources",
    {
      schema: {
        tags,
        body: object(
          {
            name: field(140),
            kind: { enum: ["git", "sale", "custom"] },
            mode: { enum: ["note", "set", "add"] },
            stageId: nullableId,
          },
          ["name", "kind", "mode"],
        ),
      },
    },
    async (r, reply) => {
      const issued = await service.connect(await viewer(r, reply, true), r.params.id, r.body);
      return reply
        .code(201)
        .send({ ...issued, endpoint: new URL(progressReceiver + issued.source.id, options.publicUrl).href });
    },
  );
  app.patch<{ Params: Params & { sourceId: string }; Body: { state: ProductSource["state"] } }>(
    base + "/:id/sources/:sourceId",
    { schema: { tags, body: object({ state: { enum: ["active", "paused", "revoked"] } }) } },
    async (r, reply) => service.state(await viewer(r, reply, true), r.params.id, r.params.sourceId, r.body.state),
  );
}

export const progressRoutes: FastifyPluginAsync<{
  db: Database;
  keyPrefix: string;
  publicUrl: string;
  ownerCheck?: OwnerCheck | undefined;
}> = async (app, options) => {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "private, no-store");
  });
  registerProductManagement(app, options, base, (request) => requireAuth(request).user);
  const service = progressService(options.db, options.keyPrefix, options.ownerCheck);
  const tags = ["product progress"];
  // A delivery does not read or mint a browser session. Its key is confined to
  // one configured source and cannot choose a target or change the workflow.
  app.post<{ Params: { sourceId: string } }>(
    progressReceiver + ":sourceId",
    { bodyLimit: 128 * 1024, schema: { tags, params: object({ sourceId: field() }) } },
    async (r) => {
      const token = /^Bearer (ytprogress_[A-Za-z0-9_-]{43})$/.exec(r.headers.authorization ?? "")?.[1] ?? "";
      return service.ingest(r.params.sourceId, token, r.body);
    },
  );
};
