import { absenceCapacityFieldKeys } from "./absence.js";
import { fieldValueSchema as fieldValue } from "../ticket-types/common.js";
import { registerAbsenceBatches } from "./absence-batch-routes.js";
import { registerTypeRetirement } from "./type-retirement.js";
import { registerConditionalWorkflow } from "./conditional-workflow.js";
import { registerCardLayouts } from "./card-layouts.js";
import { transitionChangesSchema } from "./transition-schema.js";
import { bulkOperationService } from "./bulk-operations.js";
import { mapSeries } from "../db/series.js";
import { notifier } from "../notifications/service.js";
import type { FastifyPluginAsync } from "fastify";
import {
  type BulkEditInput,
  PARENT_SUGGESTION_REASONS,
  type ParentSuggestionInput,
  ARCHIVE_REASONS,
  PRIORITIES,
  VISIBILITIES,
  type ArchiveReason,
  type MoveInput,
  type TicketCreateInput,
  type TicketPatch,
  type TicketTransition,
  type VisibilityInput,
  type WrapInput,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth } from "../auth/sessions.js";
import { nameSchema, personRefSchema } from "../directory/common.js";
import { hierarchyService } from "./hierarchy.js";
import { ticketService } from "./service.js";
import { operationService, type CloneInput, type MergeInput, type BulkCloneInput } from "./operations.js";
import { tqlService } from "./tql-service.js";
import { parentSuggestionService } from "./parent-suggestions.js";

const wipOverride = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: { reason: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" } },
} as const;
const nullableString = { type: ["string", "null"] } as const;
const date = { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const checklistItem = {
  type: "object",
  additionalProperties: false,
  required: ["text", "done"],
  properties: {
    id: { type: "string", maxLength: 64 },
    text: { type: "string", maxLength: 500 },
    done: { type: "boolean" },
    childKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
  },
} as const;

const loose = { type: "object", additionalProperties: true } as const;
const progressSchema = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      required: ["done", "total", "percent"],
      properties: { done: { type: "number" }, total: { type: "number" }, percent: { type: "integer" } },
    },
  ],
} as const;

const ticketSchema = {
  type: "object",
  required: ["id", "key", "number", "spaceId", "typeId", "statusId", "title", "version"],
  properties: {
    id: { type: "string" },
    key: { type: "string", description: "System-wide ticket key, never changed or reused" },
    canSetOwner: { type: "boolean" },
    reworkAvailable: { type: "boolean" },
    workflowReview: {
      type: "object",
      additionalProperties: false,
      required: ["required", "skipped"],
      properties: { required: { type: "boolean" }, skipped: { type: "boolean" } },
    },
    reviewPolicy: { type: "string", enum: ["any", "all"] },
    historyIncomplete: { type: "boolean" },
    importedEstimateReview: { type: "boolean" },
    importedSize: { type: ["string", "null"], enum: ["S", "M", "L", null] },
    roadmapGroup: { type: ["string", "null"] },
    legacyNumber: { type: ["string", "null"], description: "Old Taiga number, read-only; filled by the import" },
    number: { type: "integer" },
    spaceId: { type: "string" },
    typeId: { type: "string" },
    statusId: { type: "string" },
    outcome: nullableString,
    title: { type: "string" },
    description: { type: "string", description: "Markdown" },
    checklist: { type: "array", items: { ...checklistItem, required: ["id", "text", "done"] } },
    values: { type: "object", additionalProperties: fieldValue },
    priority: { type: "string", enum: PRIORITIES },
    tags: { type: "array", items: { type: "string" } },
    startDate: nullableString,
    endDate: nullableString,
    blocked: { type: "boolean" },
    blockedReason: nullableString,
    cancelReason: nullableString,
    archived: {
      anyOf: [
        {
          type: "object",
          required: ["reason", "at"],
          properties: { reason: { type: "string", enum: ARCHIVE_REASONS }, at: { type: "string" } },
        },
        { type: "null" },
      ],
    },
    people: {
      type: "object",
      properties: {
        owner: { anyOf: [personRefSchema, { type: "null" }] },
        customers: { type: "array", items: personRefSchema },
        reviewers: { type: "array", items: personRefSchema },
        assignees: { type: "array", items: personRefSchema },
        customer: { anyOf: [personRefSchema, { type: "null" }] },
        tester: { anyOf: [personRefSchema, { type: "null" }] },
        watchers: { type: "array", items: personRefSchema },
      },
    },
    version: { type: "integer", description: "Send it back with every change; a stale version gets version_conflict" },
    createdBy: { anyOf: [personRefSchema, { type: "null" }] },
    updatedBy: { anyOf: [personRefSchema, { type: "null" }] },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
    visibility: { ...loose, description: "Own and effective visibility, access list (R-2.20)" },
    numbers: {
      type: "array",
      description:
        "Flow numbers (R-2.9): one per path; parentKey is the direct parent on the path. Never use them in links",
      items: {
        type: "object",
        required: ["number", "parentKey"],
        properties: { number: { type: "string" }, parentKey: { anyOf: [{ type: "string" }, { type: "null" }] } },
      },
    },
    permissions: { ...loose, description: "What the viewer may do: for buttons; the server decides anyway" },
    documentBindings: { type: "object", additionalProperties: { type: "boolean" } },
    descriptionSections: { type: "object", additionalProperties: { type: "string" } },
    masked: {
      type: "array",
      items: { type: "string" },
      description: "Fields hidden from the viewer by the field mask",
    },
    relations: { ...loose, description: "Parents, children (unavailable ones without key and title), coverage" },
    rollup: { ...loose, description: "Progress, dates and estimates by children; «all children closed» flag (R-2.12)" },
  },
} as const;

const summarySchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    title: { type: "string" },
    typeId: { type: "string" },
    statusId: { type: "string" },
    statusName: { type: "string" },
    values: { type: "object", additionalProperties: true },
    masked: { type: "array", items: { type: "string" } },
    startDate: nullableString,
    endDate: nullableString,
    permissions: { type: "object", additionalProperties: { type: "boolean" } },
    outcome: nullableString,
    priority: { type: "string" },
    assignees: { type: "array", items: personRefSchema },
    blocked: { type: "boolean" },
    archived: { type: "boolean" },
    updatedAt: { type: "string" },
    titleOnly: { type: "boolean", description: "Only the title and progress are open to the viewer" },
    progress: progressSchema,
    coverage: { type: "integer", description: "How many goals are among the ancestors" },
    numbers: { type: "array", items: { type: "string" }, description: "Flow numbers like 1.3.2, one per path (R-2.9)" },
  },
} as const;

const keyParams = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", maxLength: 64, description: "Ticket key (TASK-12) or id" } },
} as const;
const version = { type: "integer", minimum: 1 } as const;
const withVersion = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  required: ["version", ...required],
  properties: { version, ...properties },
});

/**
 * Тикеты (YT-06, docs/adr/0012). Видны участникам пространства и суперадмину.
 * Каждое изменение несёт `version`; устаревшая версия → 409 version_conflict с актуальным тикетом в `current`.
 */
export const ticketRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (app, { db, keyPrefix }) => {
  registerCardLayouts(app, db);
  registerConditionalWorkflow(app, db);
  registerTypeRetirement(app, db);
  registerAbsenceBatches(app, db, keyPrefix);
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  const hierarchy = hierarchyService(db, tickets);
  const tags = ["tickets"];
  const suggestions = parentSuggestionService(db, tickets);
  app.post(
    "/api/v1/tickets/parent-suggestions",
    {
      schema: {
        tags,
        summary: "Suggest up to three accessible parents for a draft ticket without saving it",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["spaceId", "typeId", "title"],
          properties: {
            spaceId: { type: "string", minLength: 1, maxLength: 64 },
            typeId: { type: "string", minLength: 1, maxLength: 64 },
            title: { ...nameSchema, maxLength: 500 },
            templateId: { type: "string", minLength: 1, maxLength: 64 },
            description: { type: "string", maxLength: 2000 },
            teamId: { type: "string", minLength: 1, maxLength: 64 },
            streamIds: {
              type: "array",
              maxItems: 20,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 64 },
            },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              similar: {
                type: "array",
                maxItems: 5,
                items: { type: "object", properties: { key: { type: "string" }, title: { type: "string" } } },
              },
              items: {
                type: "array",
                maxItems: 3,
                items: {
                  type: "object",
                  required: ["key", "title", "reasons"],
                  properties: {
                    key: { type: "string" },
                    title: { type: "string" },
                    reasons: { type: "array", items: { type: "string", enum: PARENT_SUGGESTION_REASONS } },
                  },
                },
              },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const similar: { key: string; title: string }[] = [];
      const items = await suggestions.suggest(
        requireAuth(request).user,
        request.body as ParentSuggestionInput,
        similar,
      );
      return similar.length ? { items, similar } : { items };
    },
  );
  app.get(
    "/api/v1/absence/people",
    {
      schema: {
        tags,
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              items: { type: "array", items: personRefSchema },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => ({ items: await tickets.absencePeople(requireAuth(request).user) }),
  );

  app.get("/api/v1/absence/capacity-fields", async (request) => {
    requireAuth(request);
    return { keys: absenceCapacityFieldKeys(db) };
  });

  const one = { 200: ticketSchema, ...problemResponses };
  const operations = operationService(db, tickets);
  app.post(
    "/api/v1/tickets/:key/clone",
    {
      schema: {
        tags,
        summary: "Clone a ticket with optional descendants and links; idempotent by requestId",
        params: keyParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "requestId"],
          properties: {
            version,
            requestId: { type: "string", minLength: 1, maxLength: 100 },
            children: { type: "boolean" },
            links: { type: "boolean" },
          },
        },
        response: one,
      },
    },
    async (request) => await operations.clone(requireAuth(request).user, keyOf(request), request.body as CloneInput),
  );

  app.post(
    "/api/v1/tickets/:key/merge",
    {
      schema: {
        tags,
        summary: "Atomically absorb duplicate tickets into this master; old keys resolve to the master",
        params: keyParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "requestId", "duplicates"],
          properties: {
            version,
            requestId: { type: "string", minLength: 1, maxLength: 100 },
            duplicates: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["key", "version"],
                properties: { key: { type: "string", minLength: 1 }, version },
              },
            },
          },
        },
        response: one,
      },
    },
    async (request) => await operations.merge(requireAuth(request).user, keyOf(request), request.body as MergeInput),
  );

  app.post(
    "/api/v1/tickets/bulk/clone",
    {
      schema: {
        tags,
        summary: "Clone a selection atomically with mandatory versions and bulk rights",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["tickets", "requestId"],
          properties: {
            requestId: { type: "string", minLength: 1, maxLength: 100 },
            children: { type: "boolean" },
            links: { type: "boolean" },
            tickets: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["key", "version"],
                properties: { key: { type: "string", minLength: 1 }, version },
              },
            },
          },
        },
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: ticketSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await operations.bulkClone(requireAuth(request).user, request.body as BulkCloneInput),
    }),
  );

  const keyOf = (request: { params: unknown }) => (request.params as { key: string }).key;

  app.get(
    "/api/v1/tickets",
    {
      schema: {
        tags,
        summary: "Tickets of a space. Archived ones are hidden unless asked for.",
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["spaceId"],
          properties: {
            spaceId: { type: "string", maxLength: 64 },
            archived: { type: "string", enum: ["exclude", "include", "only"], default: "exclude" },
            q: { type: "string", maxLength: 4000, description: "TQL or plain words (full text)" },
            sort: { type: "string", enum: ["number", "coverage", "flow", "tql"], default: "number" },
            minCoverage: { type: "integer", minimum: 0, maximum: 1000 },
          },
        },
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: summarySchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const query = request.query as {
        spaceId: string;
        archived: "exclude" | "include" | "only";
        q?: string;
        sort?: "number" | "coverage" | "flow" | "tql";
        minCoverage?: number;
      };
      const { q, ...rest } = query;
      // Строка поиска — тот же разборщик TQL, что и везде (R-2.28): слова — полнотекст, иначе запрос.
      const only = q?.trim()
        ? new Set(
            (await tql.match(viewer, await tql.parse(q), { spaceId: query.spaceId, archived: query.archived })).ids,
          )
        : undefined;
      return { items: await tickets.list(viewer, { ...rest, ...(only ? { only } : {}) }) };
    },
  );

  app.post(
    "/api/v1/tickets",
    {
      schema: {
        tags,
        summary: "Create a ticket: from a template, or in one line (title + type)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["spaceId", "typeId", "title"],
          properties: {
            wipOverride,
            spaceId: { type: "string", maxLength: 64 },
            typeId: { type: "string", maxLength: 64 },
            title: { ...nameSchema, maxLength: 500 },
            description: { type: "string", maxLength: 100_000 },
            templateId: { type: "string", maxLength: 64 },
            startDate: date,
            endDate: date,
            values: { type: "object", maxProperties: 100, additionalProperties: fieldValue },
            people: {
              type: "object",
              additionalProperties: false,
              properties: {
                assigneeIds: { type: "array", minItems: 1, maxItems: 1, items: { type: "string", maxLength: 64 } },
              },
            },
            parentKey: { type: "string", maxLength: 40, description: "Create as a child of this ticket («+ child»)" },
            childKey: { type: "string", maxLength: 40, description: "Create as a parent of this ticket («+ parent»)" },
            beforeKey: {
              type: "string",
              maxLength: 40,
              description: "With parentKey: insert before this child; flow numbers shift (R-2.9)",
            },
          },
        },
        response: { 201: ticketSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireAuth(request);
      const ticket = await tickets.create(user, request.body as TicketCreateInput);
      request.log.info({ userId: user.id, ticket: ticket.key }, "Ticket created");
      return reply.code(201).send(ticket);
    },
  );

  app.get(
    "/api/v1/tickets/:key",
    { schema: { tags, summary: "One ticket by key or id", params: keyParams, response: one } },
    async (request) => await tickets.get(requireAuth(request).user, keyOf(request)),
  );

  app.patch(
    "/api/v1/tickets/:key",
    {
      schema: {
        tags,
        summary: "Change title, description, checklist, fields, people, priority, tags, dates, blocked flag",
        params: keyParams,
        body: withVersion({
          reviewPolicy: { type: "string", enum: ["any", "all"] },
          wipOverride,
          title: { ...nameSchema, maxLength: 500 },
          description: { type: "string", maxLength: 100_000 },
          checklist: { type: "array", maxItems: 300, items: checklistItem },
          values: { type: "object", maxProperties: 100, additionalProperties: fieldValue },
          priority: { type: "string", enum: PRIORITIES },
          tags: { type: "array", maxItems: 50, items: { type: "string", maxLength: 60 } },
          startDate: date,
          endDate: date,
          blocked: { type: "boolean" },
          blockedReason: { type: ["string", "null"], maxLength: 500 },
          people: {
            type: "object",
            additionalProperties: false,
            properties: {
              ownerId: { type: ["string", "null"], minLength: 1, maxLength: 64 },
              assigneeIds: { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } },
              customerId: { type: ["string", "null"], maxLength: 64 },
              customerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
              reviewerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
              testerId: { type: ["string", "null"], maxLength: 64 },
              watcherIds: { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } },
            },
          },
        }),
        response: one,
      },
    },
    async (request) => await tickets.update(requireAuth(request).user, keyOf(request), request.body as TicketPatch),
  );

  app.post(
    "/api/v1/tickets/:key/change-requirements",
    {
      schema: {
        tags,
        summary: "Change frozen description and acceptance criteria with an audited reason",
        params: keyParams,
        body: {
          ...withVersion({
            description: { type: "string", maxLength: 100_000 },
            checklist: { type: "array", maxItems: 300, items: checklistItem },
            reason: { type: "string", minLength: 1, maxLength: 2000 },
          }),
          required: ["version", "reason"],
        },
        response: one,
      },
    },
    async (request) =>
      await tickets.changeRequirements(
        requireAuth(request).user,
        keyOf(request),
        request.body as {
          version: number;
          description?: string;
          checklist?: NonNullable<TicketPatch["checklist"]>;
          reason: string;
        },
      ),
  );

  app.post(
    "/api/v1/tickets/:key/assign-me",
    { schema: { tags, summary: "Add me to the assignees", params: keyParams, body: withVersion({}), response: one } },
    async (request) =>
      await tickets.assignMe(requireAuth(request).user, keyOf(request), (request.body as { version: number }).version),
  );

  app.get(
    "/api/v1/tickets/:key/transition-readiness",
    {
      schema: {
        tags,
        summary: "Preview workflow entry checks without changing the ticket",
        params: keyParams,
        response: {
          200: {
            type: "object",
            required: ["version", "statusId", "choices"],
            properties: {
              version,
              statusId: { type: "string" },
              choices: {
                type: "array",
                items: {
                  type: "object",
                  required: ["statusId", "blockers"],
                  properties: {
                    statusId: { type: "string" },
                    outcome: { type: "string" },
                    blockers: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return tickets.transitionReadiness(requireAuth(request).user, keyOf(request));
    },
  );
  app.post(
    "/api/v1/tickets/:key/transition",
    {
      schema: {
        tags,
        summary: "Change status by the scheme rules",
        description:
          "Fails with transition_blocked (422) listing what the target status requires, or when a strict order forbids the move. " +
          "A done status needs an outcome; cancelling has its own action.",
        params: keyParams,
        body: withVersion(
          {
            wipOverride,
            statusId: { type: "string", maxLength: 64 },
            outcome: { type: "string", maxLength: 40 },
            changes: transitionChangesSchema,
          },
          ["statusId"],
        ),
        response: one,
      },
    },
    async (request) =>
      await tickets.transition(requireAuth(request).user, keyOf(request), request.body as TicketTransition),
  );

  app.post(
    "/api/v1/tickets/:key/cancel",
    {
      schema: {
        tags,
        summary: "Close an open ticket without completion. Requires status and close_without_completion, plus a reason",
        params: keyParams,
        body: withVersion({ reason: { type: "string", maxLength: 1000 } }, ["reason"]),
        response: one,
      },
    },
    async (request) =>
      await tickets.cancel(
        requireAuth(request).user,
        keyOf(request),
        request.body as { version: number; reason: string },
      ),
  );

  app.post(
    "/api/v1/tickets/:key/archive",
    {
      schema: {
        tags,
        summary: "Archive with a reason; the status is kept",
        params: keyParams,
        body: withVersion({ reason: { type: "string", enum: ARCHIVE_REASONS } }, ["reason"]),
        response: one,
      },
    },
    async (request) =>
      await tickets.archive(
        requireAuth(request).user,
        keyOf(request),
        request.body as { version: number; reason: ArchiveReason },
      ),
  );

  app.post(
    "/api/v1/tickets/:key/unarchive",
    {
      schema: {
        tags,
        summary: "Return from the archive with the previous status",
        params: keyParams,
        body: withVersion({}),
        response: one,
      },
    },
    async (request) =>
      await tickets.unarchive(requireAuth(request).user, keyOf(request), (request.body as { version: number }).version),
  );

  app.post(
    "/api/v1/tickets/:key/change-type",
    {
      schema: {
        tags,
        summary: "Change the type; the status moves by name, then category, otherwise you are asked",
        description:
          "When several statuses fit, the answer is status_choice_required (409) with `candidates`; repeat with statusId.",
        params: keyParams,
        body: withVersion({ typeId: { type: "string", maxLength: 64 }, statusId: { type: "string", maxLength: 64 } }, [
          "typeId",
        ]),
        response: one,
      },
    },
    async (request) =>
      await tickets.changeType(
        requireAuth(request).user,
        keyOf(request),
        request.body as { version: number; typeId: string; statusId?: string },
      ),
  );

  // ---- видимость (YT-08) ----

  app.put(
    "/api/v1/tickets/:key/visibility",
    {
      schema: {
        tags,
        summary:
          "Visibility: open, title only, hidden, or inherit (null). Inherited down the branch; an explicit child setting wins",
        params: keyParams,
        body: withVersion(
          {
            visibility: { anyOf: [{ type: "null" }, { type: "string", enum: VISIBILITIES }] },
            allow: {
              type: "array",
              maxItems: 200,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["kind", "id"],
                properties: {
                  kind: { type: "string", enum: ["person", "team", "guild"] },
                  id: { type: "string", maxLength: 64 },
                },
              },
            },
          },
          ["visibility"],
        ),
        response: one,
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      return await tickets.setVisibility(auth.user, keyOf(request), request.body as VisibilityInput);
    },
  );

  // ---- иерархия (YT-09) ----

  app.post(
    "/api/v1/tickets/:key/parents",
    {
      schema: {
        tags,
        summary: "Add a parent. Cycles are refused (hierarchy_cycle); type rules are checked (subordination_violation)",
        params: keyParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["parentKey"],
          properties: { parentKey: { type: "string", maxLength: 40 } },
        },
        response: one,
      },
    },
    async (request) =>
      await hierarchy.addParent(
        requireAuth(request).user,
        keyOf(request),
        (request.body as { parentKey: string }).parentKey,
      ),
  );

  app.delete(
    "/api/v1/tickets/:key/parents/:parentKey",
    {
      schema: {
        tags,
        summary: "Remove one parent link; other parents stay",
        params: {
          type: "object",
          required: ["key", "parentKey"],
          properties: { key: { type: "string", maxLength: 64 }, parentKey: { type: "string", maxLength: 40 } },
        },
        response: one,
      },
    },
    async (request) =>
      await hierarchy.removeParent(
        requireAuth(request).user,
        keyOf(request),
        (request.params as { parentKey: string }).parentKey,
      ),
  );

  app.post<{ Body: BulkEditInput }>(
    "/api/v1/tickets/bulk/preview",
    {
      schema: {
        tags,
        summary: "Preview each command and validate the complete atomic batch without persisting changes",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys"],
          properties: {
            keys: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 40 },
            },
            priority: { type: "string", enum: PRIORITIES },
            status: { type: "string", minLength: 1, maxLength: 120 },
            assigneeIds: { type: "array", maxItems: 1, items: { type: "string", minLength: 1, maxLength: 64 } },
          },
        },
        response: {
          200: {
            type: "object",
            properties: {
              items: { type: "array", items: { type: "object", additionalProperties: true } },
              ready: { type: "boolean" },
              count: { type: "integer" },
              error: { type: "string" },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { keys, ...patch } = request.body;
      if (!patch.priority && !patch.status && !patch.assigneeIds)
        throw new AppError(400, "validation_failed", "Empty command");
      const describe = async (ticket: Awaited<ReturnType<typeof tickets.get>>) => ({
        priority: ticket.priority,
        assignees: ticket.people.assignees.map((p) => p.name),
        status: (
          (await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(ticket.statusId)) as
            | { name: string }
            | undefined
        )?.name,
      });
      const rollback = new Error("preview rollback");
      const items = await mapSeries(keys, async (key) => {
        let result: unknown;
        try {
          // Isolate notifications because the outer HTTP request succeeds even on rollback.
          await notifier(db).scope(
            async () =>
              await db.transaction(async () => {
                const before = await tickets.get(viewer, key);
                const [after] = await tickets.bulk(viewer, {
                  ...patch,
                  keys: [before.key],
                  versions: { [before.key]: before.version },
                });
                if (!after) throw new Error("Missing preview");
                result = {
                  key: before.key,
                  version: before.version,
                  before: await describe(before),
                  after: await describe(after),
                };
                throw rollback;
              })(),
          );
        } catch (error) {
          if (error === rollback) return result;
          if (error instanceof AppError && error.status < 500) return { key, error: error.code };
          throw error;
        }
        throw new Error("Preview must roll back");
      });
      if (items.some((item) => item && typeof item === "object" && "error" in item))
        return { items, count: keys.length, ready: false };
      // Independent previews cannot detect collective WIP limits or interactions between tickets.
      // Validate the exact confirmed selection in a single transaction, then discard every side effect.
      try {
        await notifier(db).scope(
          async () =>
            await db.transaction(async () => {
              const versions = Object.fromEntries(
                items.map((item) => {
                  const row = item as { key: string; version: number };
                  return [row.key, row.version];
                }),
              );
              await tickets.bulk(viewer, { ...patch, keys, versions });
              throw rollback;
            })(),
        );
      } catch (error) {
        if (error === rollback) return { items, count: keys.length, ready: true };
        if (error instanceof AppError && error.status < 500)
          return { items, count: keys.length, ready: false, error: error.code };
        throw error;
      }
      throw new Error("Preview must roll back");
    },
  );

  app.post(
    "/api/v1/tickets/bulk",
    {
      schema: {
        tags,
        summary:
          "Bulk edit: status by name, priority, assignees, watchers — all or nothing. " +
          "Notifications: one message per recipient for the whole operation",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys"],
          properties: {
            requestId: { type: "string", format: "uuid" },
            keys: { type: "array", minItems: 1, maxItems: 200, items: { type: "string", maxLength: 40 } },
            versions: {
              type: "object",
              maxProperties: 200,
              additionalProperties: { type: "integer", minimum: 1 },
            },
            values: { type: "object", maxProperties: 100, additionalProperties: fieldValue },
            status: { type: "string", maxLength: 120 },
            outcome: { type: "string", maxLength: 64 },
            priority: { type: "string", enum: ["highest", "high", "normal", "low", "lowest"] },
            assigneeIds: { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } },
            watcherIds: { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              items: { type: "array", items: ticketSchema },
              operationId: { type: "string" },
              undoAvailable: { type: "boolean" },
              packageResult: { type: "object", additionalProperties: true },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { requestId, ...input } = request.body as BulkEditInput & { requestId?: string };
      const viewer = requireAuth(request).user;
      return await notifier(db).batch(async () =>
        requestId
          ? await bulkOperationService(db, tickets).apply(viewer, requestId, input)
          : { items: await tickets.bulk(viewer, input) },
      );
    },
  );

  app.post(
    "/api/v1/tickets/bulk/:requestId/undo",
    {
      schema: {
        tags,
        summary: "Undo an own priority/assignee batch atomically if every ticket is unchanged and still editable",
        params: {
          type: "object",
          required: ["requestId"],
          properties: { requestId: { type: "string", format: "uuid" } },
        },
        response: {
          200: {
            type: "object",
            properties: {
              items: { type: "array", items: ticketSchema },
              packageResult: { type: "object", additionalProperties: true },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) =>
      await notifier(db).batch(
        async () =>
          await bulkOperationService(db, tickets).undo(
            requireAuth(request).user,
            (request.params as { requestId: string }).requestId,
          ),
      ),
  );

  app.post(
    "/api/v1/tickets/move",
    {
      schema: {
        tags,
        summary: "Bulk change of parent / branch move in one operation; also the order among children (beforeKey)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys", "toParentKey"],
          properties: {
            keys: { type: "array", minItems: 1, maxItems: 1000, items: { type: "string", maxLength: 40 } },
            fromParentKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
            toParentKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
            beforeKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
          },
        },
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: ticketSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => await hierarchy.move(requireAuth(request).user, request.body as MoveInput),
  );

  app.post(
    "/api/v1/tickets/wrap",
    {
      schema: {
        tags,
        summary: "Wrap in a parent: a new ticket goes between the tickets and their parent (or above them)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys", "title", "typeId"],
          properties: {
            keys: { type: "array", minItems: 1, maxItems: 1000, items: { type: "string", maxLength: 40 } },
            fromParentKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
            title: { ...nameSchema, maxLength: 500 },
            typeId: { type: "string", maxLength: 64 },
            spaceId: { type: "string", maxLength: 64 },
          },
        },
        response: { 201: ticketSchema, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply.code(201).send(await hierarchy.wrap(requireAuth(request).user, request.body as WrapInput)),
  );

  app.get(
    "/api/v1/tree",
    {
      schema: {
        tags,
        summary:
          "The tree of a space or a branch. A shared ticket is listed under each parent; unavailable ones have no key or title",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            spaceId: { type: "string", maxLength: 64 },
            rootKey: { type: "string", maxLength: 40 },
            q: { type: "string", maxLength: 4000 },
            queryScope: { type: "string", enum: ["filter"] },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["nodes", "roots", "children"],
            properties: {
              nodes: { type: "object", additionalProperties: loose },
              roots: { type: "array", items: { type: "string" } },
              children: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { q, queryScope, ...query } = request.query as {
        spaceId?: string;
        rootKey?: string;
        q?: string;
        queryScope?: "filter";
      };
      const parsed = q?.trim() ? await tql.parse(q) : undefined;
      // A server snapshot carries the exact board selection, which may span spaces.
      // The compiler verifies its origin board and match rechecks every ticket ACL.
      const boardSnapshot = parsed?.where?.kind === "pred" && parsed.where.name === "boardSelection";
      const only = parsed
        ? new Set(
            (
              await tql.match(
                viewer,
                parsed,
                boardSnapshot || queryScope === "filter" ? {} : { spaceId: query.spaceId },
              )
            ).ids,
          )
        : undefined;
      return await hierarchy.tree(viewer, { ...query, ...(only ? { only } : {}) });
    },
  );
};
