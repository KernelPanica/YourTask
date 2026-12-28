import type { FastifyInstance } from "fastify";
import type { ConsolidationCommand } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { consolidationService } from "./service.js";
export function registerConsolidation(app: FastifyInstance, db: Database, keyPrefix: string) {
  const service = consolidationService(db, keyPrefix, () => app.trash);
  const text = { type: "string", minLength: 1, maxLength: 100 };
  const action = {
    type: "object",
    required: ["kind"],
    additionalProperties: false,
    properties: {
      kind: {
        type: "string",
        enum: ["transfer", "merge", "clone", "edit", "parents", "archive", "unarchive", "trash", "restore"],
      },
      targetSpaceId: text,
      targetKey: text,
      statusMap: { type: "object", additionalProperties: text },
      reason: { type: "string", maxLength: 2000 },
      groups: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          required: ["masterKey", "duplicateKeys"],
          additionalProperties: false,
          properties: { masterKey: text, duplicateKeys: { type: "array", minItems: 1, maxItems: 200, items: text } },
        },
      },
      statusTargets: {
        type: "array",
        maxItems: 200,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["keys", "status"],
          properties: { keys: { type: "array", minItems: 1, maxItems: 200, items: text }, status: text, outcome: text },
        },
      },
      preserveAllSourceContent: { type: "boolean" },
      children: { anyOf: [{ type: "boolean" }, { type: "string", enum: ["keep", "delete", "grandparent", "relink"] }] },
      links: { type: "boolean" },
      patch: { type: "object", additionalProperties: true },
      dates: {
        type: "object",
        additionalProperties: false,
        properties: {
          startDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          endDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        },
      },
      tags: { type: "array", maxItems: 200, items: { type: "string", maxLength: 120 } },
      mode: { type: "string", enum: ["replace", "add", "remove"] },
      parentKey: { anyOf: [text, { type: "null" }] },
    },
  };
  app.post<{ Body: ConsolidationCommand }>(
    "/api/v1/consolidation/preview",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["selection", "action"],
          properties: {
            selection: {
              type: "object",
              additionalProperties: false,
              required: ["includeDescendants"],
              properties: {
                keys: { type: "array", maxItems: 200, items: text },
                query: { type: "string", maxLength: 4000 },
                excludeKeys: { type: "array", maxItems: 200, items: text },
                sourceSpaceIds: { type: "array", maxItems: 20, items: text },
                includeDescendants: { type: "boolean" },
                expectedDigest: { type: "string", pattern: "^[a-f0-9]{64}$" },
              },
            },
            action,
          },
        },
      },
    },
    async (request) => service.preview(requireAuth(request).user, request.body),
  );
  app.post<{ Body: ConsolidationCommand }>("/api/v1/consolidation/mappings", async (request) =>
    service.mappings(requireAuth(request).user, request.body),
  );
  app.post<{ Body: ConsolidationCommand }>("/api/v1/consolidation/capabilities", async (request) =>
    service.capabilities(requireAuth(request).user, request.body),
  );
  for (const operation of ["confirm", "cancel", "undo"] as const)
    app.post<{ Params: { id: string } }>(`/api/v1/consolidation/:id/${operation}`, async (request) =>
      service[operation](requireAuth(request).user, request.params.id),
    );
}
