import type { FastifyInstance } from "fastify";
import type { AbsenceBatchInput } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { absenceBatchService } from "./absence-batches.js";
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const base = {
  requestId: { type: "string", minLength: 1, maxLength: 100, pattern: "^[a-zA-Z0-9_-]+$" },
  spaceId: { type: "string", minLength: 1, maxLength: 100 },
};
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId", "spaceId", "kind", "rows"],
  properties: {
    ...base,
    kind: { type: "string", enum: ["create", "dates"] },
    rows: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["personId", "startDate", "endDate"],
            properties: {
              personId: { type: "string", minLength: 1, maxLength: 100 },
              startDate: date,
              endDate: date,
              reason: { type: "string", maxLength: 5000 },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["key", "version", "startDate", "endDate"],
            properties: {
              key: { type: "string", minLength: 1, maxLength: 64 },
              version: { type: "integer", minimum: 1 },
              startDate: date,
              endDate: date,
            },
          },
        ],
      },
    },
  },
};
export function registerAbsenceBatches(app: FastifyInstance, db: Database, keyPrefix: string) {
  const service = absenceBatchService(db, keyPrefix);
  const validate = (input: AbsenceBatchInput) => {
    if (input.rows.some((row) => (input.kind === "create" ? !("personId" in row) : !("key" in row))))
      throw new AppError(400, "validation_failed", "Rows do not match the batch kind");
  };
  const query = {
    type: "object",
    additionalProperties: false,
    required: ["spaceId"],
    properties: { spaceId: base.spaceId, q: { type: "string", maxLength: 4000 } },
  };
  app.get<{ Querystring: { spaceId: string; q?: string } }>(
    "/api/v1/absence/batches/options",
    { schema: { querystring: query } },
    async (request) => service.options(requireAuth(request).user, request.query.spaceId),
  );
  app.get<{ Querystring: { spaceId: string; q?: string } }>(
    "/api/v1/absence/batches/selection",
    { schema: { querystring: query } },
    async (request) => service.selection(requireAuth(request).user, request.query.spaceId, request.query.q ?? ""),
  );
  app.post<{ Body: AbsenceBatchInput }>(
    "/api/v1/absence/batches/preview",
    { schema: { body: schema } },
    async (request) => {
      validate(request.body);
      return service.preview(requireAuth(request).user, request.body);
    },
  );
  app.post<{ Body: AbsenceBatchInput }>("/api/v1/absence/batches", { schema: { body: schema } }, async (request) => {
    validate(request.body);
    return service.apply(requireAuth(request).user, request.body);
  });
  app.post<{ Params: { id: string } }>("/api/v1/absence/batches/:id/undo", async (request) =>
    service.undo(requireAuth(request).user, request.params.id),
  );
}
