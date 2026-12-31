import { cardEditFields, participantFields } from "../tickets/card-edit-schema.js";
import type { registerFileTransfers, attachmentService } from "../attachments/routes.js";
import { nameSchema, visibleSql } from "../directory/common.js";
import { configureWorkloadCapacity } from "./workload-capacity.js";
import { dashEditOptions } from "./yourdash-edit-options.js";
import { configureAbsenceCapacity } from "../tickets/absence.js";
import type { WorkloadCapacityConfig } from "./workload-capacity.js";
import { readYourDashWorkload } from "./yourdash-workload.js";
import { readSprintReports } from "../sprint-report.js";
import { readBoardFilterCatalog } from "../boards/views.js";
import { typeService } from "../ticket-types/types.js";
import type { registerProductManagement } from "../progress/routes.js";
import { progressService } from "../progress/service.js";
import { layoutSchema, reportLayouts, type LayoutInput } from "./report-layouts.js";
import { registerDashViews } from "./dash-views.js";
import { roadmapDateService, type RoadmapDateInput } from "./roadmap-dates.js";
import { roadmapDimensions } from "./roadmap-dimensions.js";
import { canExportRoster, rosterExport } from "./roster-export.js";
import { canExportReport, exportSelection } from "./report-export.js";
import { activityReport } from "@yourworkspace/client/activity-report";
import { openActivityStream } from "./yourdash-report.js";
import { readActivityPage } from "./yourdash-activity.js";
import {
  activityHeader,
  activityPageSize,
  activityVersion,
  compactActivityPageSize,
} from "@yourworkspace/client/activity";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import {
  readDelegationPublicKey,
  delegatedReportExport,
  yourDashReportViewerSubject,
  yourDashViewerSubject,
  yourDashWriteViewerSubject,
  yourDashWorkViewerSubject,
} from "../auth/delegation.js";
import { eq } from "drizzle-orm";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { isAbsenceType } from "../tickets/absence.js";
import { createCommentService } from "../tickets/comment-service.js";
import { roadmapColumns, roadmapFields } from "./yourdash-columns.js";
import { projectTicketHistory } from "../tickets/comments.js";
import { linkService } from "../tickets/links.js";
import { hierarchyService } from "../tickets/hierarchy.js";
import {
  descriptionWithoutFields,
  PRIORITIES,
  type TicketPatch,
  type Priority,
  type FieldValue,
  type TicketCreateInput,
} from "@yourtask/contracts";
import { ticketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";
import { AppError, problemResponses } from "../errors.js";
import { readYourDashWorkFilters } from "./yourdash-work-filters.js";
import { absenceRisks } from "./absence-risks.js";
import { listYourDashPeople } from "./yourdash-people.js";

const group = {
  type: "object",
  required: ["id", "name"],
  properties: { id: { type: "string" }, name: { type: "string" } },
} as const;

const person = {
  type: "object",
  required: ["id", "subject", "name", "wipLimit", "teams", "guilds"],
  properties: {
    id: { type: "string" },
    subject: { type: "string" },
    name: { type: "string" },
    membership: { type: "object", additionalProperties: true },
    spaceMemberships: {
      type: "array",
      items: {
        type: "object",
        properties: { spaceId: { type: "string" }, spaceName: { type: "string" }, current: { type: "boolean" } },
      },
    },
    coreMembership: {
      type: "object",
      required: ["spaceId", "spaceName", "current"],
      properties: { spaceId: { type: "string" }, spaceName: { type: "string" }, current: { type: "boolean" } },
    },
    wipLimit: { type: ["integer", "null"] },
    teams: { type: "array", items: group },
    guilds: { type: "array", items: group },
  },
} as const;

export const yourDashRoutes: FastifyPluginAsync<{
  db: Database;
  registerProductManagement: typeof registerProductManagement;
  registerFileTransfers: typeof registerFileTransfers;
  publicKey: string;
  keyPrefix: string;
  attachments: ReturnType<typeof attachmentService>;
  coreSpaceId?: string;
  workloadCapacity?: WorkloadCapacityConfig | undefined;
  publicUrl: string;
}> = async (
  app,
  {
    db,
    publicKey,
    keyPrefix,
    attachments,
    coreSpaceId,
    publicUrl,
    workloadCapacity,
    registerProductManagement,
    registerFileTransfers,
  },
) => {
  configureAbsenceCapacity(db, workloadCapacity?.fields);
  configureWorkloadCapacity(db, workloadCapacity);
  const key = publicKey ? readDelegationPublicKey(publicKey) : null;
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
  });
  app.get(
    "/api/v1/integrations/yourdash/people",
    {
      schema: {
        tags: ["integrations"],
        summary: "People in the YourDash viewer's managed feature teams and guilds",
        security: [{ yourDashDelegation: [] }],
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: { items: { type: "array", items: person }, canExport: { type: "boolean" } },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!key) throw new AppError(503, "integration_unavailable", "YourDash delegation is not configured");
      const subject = yourDashViewerSubject(request.headers.authorization, key);
      if (!subject) {
        reply.header("WWW-Authenticate", 'Bearer realm="YourDash"');
        throw new AppError(401, "unauthenticated", "A valid YourDash delegation assertion is required");
      }
      const current = (request.query as { scope?: string }).scope === "current";
      const result = await listYourDashPeople(db, subject, current ? "current" : "history", undefined, coreSpaceId);
      if (!result) throw new AppError(403, "forbidden", "Viewer is not available in YourTask");
      if (!current) return result;
      const viewer = await orm(db).select().from(users).where(eq(users.yourspaceSubject, subject)).get();
      const service = ticketService(db, keyPrefix);
      return { ...result, canExport: !!viewer && canExportRoster(await service.access.context(viewer)) };
    },
  );
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  const directory = orm(db);

  async function workViewer(request: FastifyRequest, reply: FastifyReply, report = false, write = false) {
    reply.header("Cache-Control", "no-store");
    if (!key) throw new AppError(503, "integration_unavailable", "YourDash delegation is not configured");
    const subject = (
      write ? yourDashWriteViewerSubject : report ? yourDashReportViewerSubject : yourDashWorkViewerSubject
    )(request.headers.authorization, key);
    if (!subject) {
      reply.header("WWW-Authenticate", 'Bearer realm="YourDash"');
      throw new AppError(401, "unauthenticated", "A valid YourDash work delegation assertion is required");
    }
    const viewer = await directory.select().from(users).where(eq(users.yourspaceSubject, subject)).get();
    if (!viewer || viewer.isTest || viewer.deactivatedAt !== null)
      throw new AppError(403, "forbidden", "Viewer is not available in YourTask");
    return viewer;
  }

  registerFileTransfers(app, attachments, "/api/v1/integrations/yourdash", (request, reply) =>
    workViewer(request, reply, false, request.method !== "GET" && request.method !== "HEAD"),
  );
  registerDashViews(app, tql, workViewer, (viewer) => readBoardFilterCatalog(db, tickets, viewer));
  const layouts = reportLayouts(db, tql);
  const dashboardPath = "/api/v1/integrations/yourdash/dashboards";
  app.get(dashboardPath, async (request, reply) => layouts.list(await workViewer(request, reply)));
  app.post<{ Body: LayoutInput }>(dashboardPath, { schema: { body: layoutSchema } }, async (request, reply) => {
    const viewer = await workViewer(request, reply, false, true);
    const { id } = await layouts.change(viewer, request.body);
    return { id, ...(await layouts.list(viewer)) };
  });
  app.get(
    "/api/v1/integrations/yourdash/sprints",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { boardId: { type: "string", maxLength: 64 } },
        },
      },
    },
    async (request, reply) =>
      readSprintReports(
        db,
        keyPrefix,
        await workViewer(request, reply),
        (request.query as { boardId?: string }).boardId,
      ),
  );
  app.get<{ Querystring: { q?: string; from: string; to: string; spaceId?: string } }>(
    "/api/v1/integrations/yourdash/workload",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["from", "to"],
          properties: {
            q: { type: "string", maxLength: 4000 },
            spaceId: { type: "string", minLength: 1, maxLength: 128 },
            from: { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
            to: { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const viewer = await workViewer(request, reply);
      const { q = "", from, to } = request.query;
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      reply.raw.once("close", disconnect);
      try {
        if (reply.raw.destroyed) return;
        return await readYourDashWorkload(db, tickets, viewer, {
          q,
          from,
          to,
          signal: controller.signal,
          workloadCapacity,
          ...(request.query.spaceId ? { spaceId: request.query.spaceId } : {}),
          ...(coreSpaceId ? { coreSpaceId } : {}),
        });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        reply.raw.off("close", disconnect);
      }
    },
  );
  const progress = progressService(db, keyPrefix);
  registerProductManagement(
    app,
    { db, keyPrefix, publicUrl },
    "/api/v1/integrations/yourdash/tracked-products",
    (request, reply, write) => workViewer(request, reply, false, write),
    async (viewer) => {
      const catalogue = await progress.catalogue(viewer);
      const ids = [...new Set([...catalogue.creatableSpaceIds, ...catalogue.items.map((item) => item.spaceId)])];
      const spaces = ids.length
        ? await db
            .prepare(`SELECT id,name FROM spaces WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY lower(name),id`)
            .all(...ids)
        : [];
      const linkTypes = (await linkService(db, tickets).types(viewer)).map(({ id, name }) => ({ id, name }));
      return { ...catalogue, spaces: spaces as { id: string; name: string }[], linkTypes };
    },
  );
  app.get("/api/v1/integrations/yourdash/product-progress", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return { items: await progress.summaries(await workViewer(request, reply)) };
  });

  app.get(
    "/api/v1/integrations/yourdash/" + activityReport.path,
    {
      schema: {
        tags: ["integrations"],
        summary: "One consistent stream of the viewer's people and work activity",
        security: [{ yourDashDelegation: [] }],
        querystring: {
          type: "object",
          properties: { from: { type: "string" }, to: { type: "string" } },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const periodQuery = request.query as { from?: string; to?: string };
      const period =
        periodQuery.from !== undefined || periodQuery.to !== undefined
          ? { from: periodQuery.from ?? "", to: periodQuery.to ?? "" }
          : undefined;
      const stop = new AbortController();
      const disconnect = () => stop.abort();
      reply.raw.once("close", disconnect);
      try {
        const stream = await openActivityStream(
          db,
          tickets,
          tql,
          () => workViewer(request, reply, true),
          stop.signal,
          () => request.log.warn("Activity report ended before completion"),
          period,
          coreSpaceId,
        );
        return reply.type(activityReport.contentType).header("X-Accel-Buffering", "no").send(stream);
      } catch (error) {
        reply.raw.off("close", disconnect);
        stop.abort();
        throw error;
      }
    },
  );

  const loose = { type: "object", additionalProperties: true } as const;
  const response = { 200: loose, ...problemResponses };
  const security = [{ yourDashDelegation: [] }];
  app.get(
    "/api/v1/integrations/yourdash/work-filters",
    {
      schema: {
        tags: ["integrations"],
        summary: "Filter options from the delegated viewer's active readable work",
        security,
        querystring: { type: "object", properties: {}, additionalProperties: false },
        response: {
          200: {
            type: "object",
            required: ["spaces", "featureTeams", "assignees"],
            properties: {
              spaces: { type: "array", items: group },
              featureTeams: { type: "array", items: group },
              assignees: { type: "array", items: group },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => readYourDashWorkFilters(db, tickets, () => workViewer(request, reply)),
  );
  app.get<{ Querystring: { q: string; spaceId?: string; limit?: number; offset?: number } }>(
    "/api/v1/integrations/yourdash/tickets",
    {
      schema: {
        tags: ["integrations"],
        summary: "TQL ticket results with the delegated YourDash viewer’s YourTask permissions",
        security,
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", maxLength: 4000 },
            spaceId: { type: "string", maxLength: 64 },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
        response,
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply);
      const result = await tql.search(viewer, request.query);
      const fullItems = result.items.filter((item) => !item.titleOnly);
      if (!fullItems.length) return result;

      const ids = fullItems.map((item) => item.id);
      const risks = await absenceRisks(db, tickets, viewer, ids);
      const dimensions = await roadmapDimensions(db, tickets, viewer, ids);
      const ctx = await tickets.access.context(viewer);
      const access = await tickets.access.evaluateMany(viewer, ids, ctx);
      const masks = await tickets.access.maskedFieldsFor(new Map([...access].map(([id, a]) => [id, a.profiles])));
      const marks = ids.map(() => "?").join(",");
      const rows = (await db
        .prepare(
          `SELECT t.id, t.version, t.archived_at, t.start_date, t.end_date, t.history_incomplete, t.outcome, s.category AS status_category, s.name AS status_name
         FROM tickets t JOIN scheme_statuses s ON s.id = t.status_id
         WHERE t.id IN (${marks})`,
        )
        .all(...ids)) as {
        id: string;
        version: number;
        archived_at: number | null;
        start_date: string | null;
        end_date: string | null;
        history_incomplete: number;
        status_name: string;
        status_category: string;
        outcome: string | null;
      }[];
      const byId = new Map(rows.map((row) => [row.id, row]));
      const historyRows = (await db
        .prepare(
          `SELECT ticket_id, at, to_value FROM ticket_history
         WHERE field = 'status' AND ticket_id IN (${marks}) ORDER BY ticket_id, id`,
        )
        .all(...ids)) as { ticket_id: string; at: number; to_value: string | null }[];
      const histories = new Map<string, { at: number; category: string }[]>();
      for (const row of historyRows) {
        if (!row.to_value) continue;
        let category = "";
        try {
          const value = JSON.parse(row.to_value) as { raw?: { category?: unknown } };
          if (typeof value.raw?.category === "string") category = value.raw.category;
        } catch {
          continue;
        }
        const periods = histories.get(row.ticket_id) ?? [];
        periods.push({ at: row.at, category });
        histories.set(row.ticket_id, periods);
      }

      return {
        ...result,
        canExportReport:
          result.items.length === ids.length &&
          canExportReport(
            tickets.access.isAdmin(ctx) ||
              delegatedReportExport(request.headers.authorization, key, viewer.yourspaceSubject, false),
            ids,
            access,
          ),
        items: result.items.map((item) => {
          if (item.titleOnly) return item;
          const row = byId.get(item.id);
          const historyIncomplete = row?.history_incomplete === 1;
          const periods = historyIncomplete || isAbsenceType(item.typeId) ? [] : (histories.get(item.id) ?? []);
          const startedAt = periods.find((period) => period.category === "in_progress")?.at;
          const doneAt =
            startedAt === undefined || row?.status_category !== "done" || row.outcome === "cancelled"
              ? undefined
              : periods.filter((period) => period.category === "done" && period.at >= startedAt).at(-1)?.at;
          return {
            ...item,
            timeline: {
              version: row?.version,
              canSchedule:
                row?.archived_at === null &&
                !!access.get(item.id)?.rights.has("dates") &&
                !masks.get(item.id)?.has("startDate") &&
                !masks.get(item.id)?.has("endDate") &&
                !isAbsenceType(item.typeId),
              dimensions: dimensions.get(item.id),
              ...(risks.has(item.id) ? { absenceRisk: true } : {}),
              statusName: row?.status_name ?? null,
              startDate: masks.get(item.id)?.has("startDate") ? null : (row?.start_date ?? null),
              endDate: masks.get(item.id)?.has("endDate") ? null : (row?.end_date ?? null),
              observedStart: startedAt === undefined ? null : new Date(startedAt).toISOString(),
              observedEnd: doneAt === undefined ? null : new Date(doneAt).toISOString(),
              historyIncomplete,
            },
          };
        }),
      };
    },
  );

  const editing = dashEditOptions(db, tickets);
  const comments = createCommentService(db, tickets);

  app.get<{ Querystring: { keys: string } }>(
    "/api/v1/integrations/yourdash/planning-columns",
    {
      schema: {
        tags: ["integrations"],
        security,
        response,
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["keys"],
          properties: {
            keys: { type: "string", maxLength: 3249, pattern: "^[a-zA-Z0-9_-]{1,64}(,[a-zA-Z0-9_-]{1,64}){0,49}$" },
          },
        },
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply);
      return roadmapColumns(db, tickets, viewer, [...new Set(request.query.keys.split(","))]);
    },
  );
  app.get("/api/v1/integrations/yourdash/planning-options", async (request, reply) => {
    const viewer = await workViewer(request, reply);
    if (!(await tickets.access.hasWorkspaceAccess(viewer, await tickets.access.context(viewer))))
      throw new AppError(403, "forbidden", "Workspace access required");
    return {
      spaces: await editing.spaces(viewer),
      types: (await typeService(db).list(viewer))
        .filter((type) => type.creationEnabled !== false)
        .map(({ id, name, templates }) => ({ id, name, templates })),
      links: (await linkService(db, tickets).types(viewer)).map(({ id, name }) => ({ id, name })),
    };
  });
  const scheduling = roadmapDateService(db, tickets);
  const hierarchy = hierarchyService(db, tickets);
  const links = linkService(db, tickets);
  type Command =
    | { action: "dates-preview"; input: RoadmapDateInput }
    | { action: "dates-apply"; input: RoadmapDateInput; previewId: string; requestId: string }
    | { action: "dates-undo"; operationId: string }
    | { action: "export"; q: string }
    | { action: "roster-export"; subjectIds: string[]; columns: string[]; audit: boolean }
    | { action: "title"; key: string; version: number; title: string }
    | {
        action: "card-edit";
        key: string;
        version: number;
        patch: Pick<TicketPatch, keyof typeof cardEditFields> & {
          people?: Pick<NonNullable<TicketPatch["people"]>, keyof typeof participantFields>;
        };
      }
    | { action: "priority"; key: string; version: number; priority: Priority }
    | { action: "comment"; key: string; version: number; body: string }
    | { action: "field"; key: string; version: number; fieldKey: string; value: FieldValue }
    | { action: "transition"; key: string; version: number; statusId: string; outcome?: string }
    | { action: "move"; key: string; fromParentKey: string | null; toParentKey: string | null }
    | { action: "assign"; key: string; version: number; assigneeIds: string[] }
    | { action: "parent" | "parent-remove"; key: string; parentKey: string }
    | { action: "order"; key: string; parentKey: string | null; beforeKey: string | null }
    | { action: "dependency"; key: string; targetKey: string; typeId?: string; direction?: "in" | "out" }
    | {
        action: "dependency-update";
        key: string;
        version: number;
        linkId: string;
        typeId: string;
        direction: "in" | "out";
        previousTypeId: string;
        previousDirection: "in" | "out";
      }
    | { action: "dependency-remove"; key: string; linkId: string }
    | {
        action: "create";
        spaceId: string;
        typeId: string;
        templateId?: string;
        title: string;
        parentKey?: string;
        childKey?: string;
      };
  const keyValue = { type: "string", minLength: 1, maxLength: 64 } as const;
  app.post<{ Body: Command }>(
    "/api/v1/integrations/yourdash/commands",
    {
      schema: {
        tags: ["integrations"],
        security,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["action"],
          properties: {
            input: {
              type: "object",
              additionalProperties: false,
              required: ["key", "version", "startDate", "endDate", "autoShift"],
              properties: {
                key: keyValue,
                version: { type: "integer", minimum: 1 },
                startDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
                endDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
                autoShift: { type: "boolean" },
                preserveGaps: { type: "boolean" },
                milestones: { type: "array", items: keyValue, maxItems: 100, uniqueItems: true },
              },
            },
            subjectIds: {
              type: "array",
              minItems: 1,
              maxItems: 10000,
              uniqueItems: true,
              items: { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" },
            },
            columns: {
              type: "array",
              minItems: 1,
              maxItems: 7,
              uniqueItems: true,
              items: { enum: ["username", "displayName", "roleTitle", "city", "timezone", "teams", "guilds"] },
            },
            audit: { type: "boolean" },
            previewId: { type: "string", pattern: "^[a-f0-9]{64}$" },
            requestId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
            operationId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
            q: { type: "string", maxLength: 4000 },
            action: {
              enum: [
                "dates-preview",
                "dates-apply",
                "dates-undo",
                "export",
                "roster-export",
                "title",
                "priority",
                "card-edit",
                "comment",
                "field",
                "transition",
                "move",
                "assign",
                "parent",
                "parent-remove",
                "order",
                "dependency",
                "dependency-remove",
                "dependency-update",
                "create",
              ],
            },
            patch: {
              type: "object",
              additionalProperties: false,
              minProperties: 1,
              properties: {
                ...cardEditFields,
                people: {
                  type: "object",
                  additionalProperties: false,
                  minProperties: 1,
                  properties: participantFields,
                },
              },
            },
            priority: { type: "string", enum: PRIORITIES },
            body: { type: "string", minLength: 1, maxLength: 50000 },
            fieldKey: keyValue,
            value: {
              anyOf: [
                { type: "null" },
                { type: "number" },
                { type: "string", maxLength: 5000 },
                { type: "array", maxItems: 200, items: keyValue },
              ],
            },
            statusId: keyValue,
            outcome: keyValue,
            fromParentKey: { anyOf: [keyValue, { type: "null" }] },
            toParentKey: { anyOf: [keyValue, { type: "null" }] },
            key: keyValue,
            version: { type: "integer", minimum: 1 },
            assigneeIds: { type: "array", maxItems: 50, uniqueItems: true, items: keyValue },
            parentKey: { anyOf: [keyValue, { type: "null" }] },
            beforeKey: { anyOf: [keyValue, { type: "null" }] },
            targetKey: keyValue,
            linkId: keyValue,
            previousTypeId: keyValue,
            previousDirection: { type: "string", enum: ["in", "out"] },
            direction: { type: "string", enum: ["in", "out"] },
            spaceId: keyValue,
            typeId: keyValue,
            templateId: keyValue,
            title: { ...nameSchema, maxLength: 500 },
            childKey: keyValue,
          },
          allOf: Object.entries({
            "dates-preview": ["input"],
            "dates-apply": ["input", "previewId", "requestId"],
            "dates-undo": ["operationId"],
            export: ["q"],
            "roster-export": ["subjectIds", "columns", "audit"],
            title: ["key", "version", "title"],
            "card-edit": ["key", "version", "patch"],
            priority: ["key", "version", "priority"],
            comment: ["key", "version", "body"],
            field: ["key", "version", "fieldKey", "value"],
            transition: ["key", "version", "statusId"],
            move: ["key", "fromParentKey", "toParentKey"],
            assign: ["key", "version", "assigneeIds"],
            parent: ["key", "parentKey"],
            "parent-remove": ["key", "parentKey"],
            order: ["key", "parentKey", "beforeKey"],
            dependency: ["key", "targetKey"],
            "dependency-remove": ["key", "linkId"],
            "dependency-update": [
              "key",
              "version",
              "linkId",
              "typeId",
              "direction",
              "previousTypeId",
              "previousDirection",
            ],
            create: ["spaceId", "typeId", "title"],
          }).map(([action, required]) => ({ if: { properties: { action: { const: action } } }, then: { required } })),
        },
        response,
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply, false, true),
        command = request.body;
      if (command.action === "dates-preview") return scheduling.preview(viewer, command.input);
      if (command.action === "dates-apply")
        return scheduling.apply(viewer, command.input, command.previewId, command.requestId);
      if (command.action === "dates-undo") return scheduling.undo(viewer, command.operationId);
      if (command.action === "roster-export") return rosterExport(db, tickets, viewer, command);
      if (command.action === "export")
        return exportSelection(
          db,
          tickets,
          tql,
          viewer,
          command.q,
          delegatedReportExport(request.headers.authorization, key, viewer.yourspaceSubject, true),
        );
      if (command.action === "card-edit") {
        const { patch } = command;
        if (!Object.keys(patch).length || (patch.people && !Object.keys(patch.people).length))
          throw new AppError(400, "validation_failed", "Choose a field to edit");
        return tickets.update(viewer, command.key, { ...patch, version: command.version });
      }
      if (command.action === "title")
        return tickets.update(viewer, command.key, { version: command.version, title: command.title });
      if (command.action === "priority")
        return tickets.update(viewer, command.key, { version: command.version, priority: command.priority });
      if (command.action === "comment") {
        return db.transaction(async () => {
          const { row, acc } = await tickets.load(viewer, command.key);
          tickets.requireRight(acc, "comment");
          await tickets.checkVersion(viewer, row, command.version);
          const comment = await comments.create(viewer, command.key, command.body);
          return { id: comment.id };
        })();
      }
      if (command.action === "field")
        return editing.setField(viewer, command.key, command.version, command.fieldKey, command.value);
      if (command.action === "transition")
        return tickets.transition(viewer, command.key, {
          version: command.version,
          statusId: command.statusId,
          ...(command.outcome ? { outcome: command.outcome } : {}),
        });
      if (command.action === "move") {
        const ticket = await tickets.get(viewer, command.key);
        if (
          command.fromParentKey
            ? !ticket.relations.parents.some((parent) => parent.available && parent.key === command.fromParentKey)
            : ticket.relations.parents.length > 0
        )
          throw new AppError(400, "validation_failed", "Choose an existing accessible source branch");
        return hierarchy.move(viewer, {
          keys: [command.key],
          fromParentKey: command.fromParentKey,
          toParentKey: command.toParentKey,
        });
      }
      if (command.action === "assign")
        return tickets.update(viewer, command.key, {
          version: command.version,
          people: { assigneeIds: command.assigneeIds },
        });
      if ((command.action === "parent" || command.action === "parent-remove") && !command.parentKey)
        throw new AppError(400, "validation_failed", "Parent key is required");
      if (command.action === "parent") return hierarchy.addParent(viewer, command.key, command.parentKey);
      if (command.action === "parent-remove") return hierarchy.removeParent(viewer, command.key, command.parentKey);
      if (command.action === "order") {
        const ticket = await tickets.get(viewer, command.key);
        if (
          command.parentKey
            ? !ticket.relations.parents.some((parent) => parent.available && parent.key === command.parentKey)
            : ticket.relations.parents.length > 0
        )
          throw new AppError(400, "validation_failed", "Choose an existing parent branch to reorder");
        return hierarchy.move(viewer, {
          keys: [command.key],
          fromParentKey: command.parentKey,
          toParentKey: command.parentKey,
          beforeKey: command.beforeKey,
        });
      }
      if (command.action === "dependency-update") {
        return db.transaction(async () => {
          const item = await tickets.load(viewer, command.key);
          await tickets.checkVersion(viewer, item.row, command.version);
          await tickets.lockVersions(viewer, [item.row]);
          // Changing a link need not bump the ticket version. Compare the selected
          // relation too, after locking its endpoint, so a newer change is not lost.
          const ticket = await tickets.get(viewer, command.key);
          const link = ticket.relations.links.find((l) => l.id === command.linkId && l.ticket.available);
          if (!link) throw new AppError(404, "not_found", "Dependency not found");
          if (link.typeId !== command.previousTypeId || link.direction !== command.previousDirection)
            throw new AppError(409, "version_conflict", "Dependency changed");
          return links.change(viewer, command.linkId, {
            fromKey: command.key,
            typeId: command.typeId,
            direction: command.direction,
          });
        })();
      }
      if (command.action === "dependency-remove") {
        const ticket = await tickets.get(viewer, command.key);
        if (!ticket.relations.links.some((link) => link.id === command.linkId && link.ticket.available))
          throw new AppError(404, "not_found", "Dependency not found");
        return links.remove(viewer, command.linkId, command.key);
      }
      if (command.action === "dependency") {
        const block = (await links.types(viewer)).find((type) =>
          command.typeId ? type.id === command.typeId : type.key === "blocks",
        );
        if (!block) throw new AppError(400, "validation_failed", "Relation is not configured");
        return links.add(viewer, command.key, {
          typeId: block.id,
          targetKey: command.targetKey,
          ...(command.direction ? { direction: command.direction } : {}),
        });
      }
      const { action, ...input } = command;
      return tickets.create(viewer, input as TicketCreateInput);
    },
  );

  // Deliberately separate from work:read: existing read assertions never authorize writes.
  app.patch<{ Params: { key: string }; Body: { version: number; startDate?: string | null; endDate?: string | null } }>(
    "/api/v1/integrations/yourdash/tickets/:key/dates",
    {
      schema: {
        tags: ["integrations"],
        security,
        params: { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 64 } } },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version"],
          minProperties: 2,
          properties: {
            version: { type: "integer", minimum: 1 },
            startDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
            endDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
        },
        response,
      },
    },
    async (request, reply) =>
      tickets.update(await workViewer(request, reply, false, true), request.params.key, request.body),
  );

  app.get<{ Querystring: { q: string; spaceId?: string; view?: "status"; limit: number; offset: number } }>(
    "/api/v1/integrations/yourdash/activity-tickets",
    {
      schema: {
        tags: ["integrations"],
        summary: "Bounded activity projections with the delegated viewer's ticket and history permissions",
        security,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 4000, default: "" },
            spaceId: { type: "string", maxLength: 64 },
            view: { type: "string", enum: ["status"] },
            limit: { type: "integer", minimum: 1, maximum: 10000, default: activityPageSize },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
        response,
      },
    },
    async (request, reply) => {
      const compact = request.headers[activityHeader.toLowerCase()] === String(activityVersion);
      // Only status periods may be requested for a whole analytics selection.
      if (request.query.view === "status") {
        if (compact || request.query.offset !== 0)
          throw new AppError(400, "validation_failed", "Status selection must be one complete read");
      } else if (request.query.limit > (compact ? compactActivityPageSize : activityPageSize))
        throw new AppError(400, "validation_failed", "Activity page exceeds the limit for this format");
      return readActivityPage(db, tickets, tql, () => workViewer(request, reply), request.query, compact);
    },
  );

  const params = {
    type: "object",
    required: ["key"],
    properties: { key: { type: "string", maxLength: 64 } },
  } as const;
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket details for the delegated viewer",
        params,
        security,
        response,
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply);
      const ticket = await tickets.get(viewer, request.params.key);
      const planning = await editing.detail(viewer, ticket);
      return planning ? { ...ticket, planning } : ticket;
    },
  );
  for (const kind of ["assignees", "participants"] as const)
    app.get<{ Params: { key: string } }>(
      "/api/v1/integrations/yourdash/tickets/:key/" + kind,
      {
        schema: {
          tags: ["integrations"],
          summary: "Active assignment candidates for one editable ticket",
          params,
          security,
          response,
        },
      },
      async (request, reply) => {
        const viewer = await workViewer(request, reply);
        const ticket = await tickets.get(viewer, request.params.key);
        if (
          ticket.archived ||
          !(kind === "assignees" ? ticket.permissions.assign : ticket.permissions.edit) ||
          ticket.masked.includes("people") ||
          (kind === "assignees" && ticket.masked.some((key) => ["assignees", "people.assigneeIds"].includes(key)))
        )
          throw new AppError(403, "forbidden", "Assignment is not available for this ticket");
        // A filter facet omits colleagues without any work. Use the same active directory
        // as Task's picker and disclose only the selection key and display name.
        const items = await db
          .prepare(
            `SELECT id,name FROM users WHERE deactivated_at IS NULL AND ${visibleSql(viewer)}
        ORDER BY lower(name),id LIMIT 5000`,
          )
          .all();
        return { items };
      },
    );
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key/card",
    {
      schema: {
        tags: ["integrations"],
        summary: "Open one roadmap ticket with its discussion and authorized file links",
        params,
        security,
        response,
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply);
      const ticket = await tickets.get(viewer, request.params.key);
      const planning = await editing.detail(viewer, ticket);
      const [cells] = await roadmapFields(db, tickets, viewer, [ticket]);
      const discussion = await comments.list(viewer, ticket.key);
      const files = await attachments.list(viewer, ticket.key);
      const status = (await db
        .prepare("SELECT name,freeze_requirements FROM scheme_statuses WHERE id=?")
        .get(ticket.statusId)) as { name: string; freeze_requirements: number } | undefined;
      return {
        ...ticket,
        planning,
        statusName: status?.name,
        frozenRequirements: status?.freeze_requirements === 1,
        fields: cells?.fields,
        descriptionBody: descriptionWithoutFields(
          ticket.description,
          (cells?.fields ?? []).flatMap((field) => {
            const heading = ticket.descriptionSections?.[field.key];
            return heading ? [{ heading, text: field.text }] : [];
          }),
        ),
        comments: discussion.map(({ id, authorName, body, createdAt, editedAt, deleted }) => ({
          id,
          authorName,
          body,
          createdAt,
          editedAt,
          deleted,
        })),
        attachments: files.map(({ id, name, size, url, revision, purpose, canReplace, group }) => ({
          id,
          name,
          size,
          url,
          revision,
          purpose,
          canReplace,
          group,
        })),
      };
    },
  );
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key/history",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket change history for the delegated viewer",
        params,
        security,
        response,
      },
    },
    async (request, reply) =>
      await projectTicketHistory(db, tickets, await workViewer(request, reply), request.params.key),
  );
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key/status-history",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket status periods for the delegated viewer",
        params,
        security,
        response,
      },
    },
    async (request, reply) => {
      const viewer = await workViewer(request, reply);
      const { row } = await tickets.load(viewer, request.params.key);
      const historyIncomplete = row.history_incomplete === 1;
      const items = isAbsenceType(row.type_id) || historyIncomplete ? [] : await tickets.history.statusPeriods(row.id);
      return { key: row.key, items, ...(historyIncomplete ? { historyIncomplete } : {}) };
    },
  );
};
