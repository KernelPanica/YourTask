import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type {
  CreateProductSource,
  CreateProductStage,
  ProductDefinition,
  ProductOverview,
  ProductSource,
  ProductStage,
  ProductSummary,
  ProductUpdate,
  ProgressEntry,
  ProgressSummary,
} from "@yourtask/contracts";
import { CANCELLED_OUTCOME } from "@yourtask/contracts";
import { effectiveSpaceRights } from "../access/policy.js";
import { forbidden, type ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import { orm, type Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { users } from "../db/schema.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { ticketService } from "../tickets/service.js";
import {
  decimal,
  decodeEvent,
  formatted,
  invalid,
  label,
  projectJournal,
  type EntryInput,
  type JournalRow,
  measureProgress,
} from "./journal.js";

interface ProductRow extends ProductDefinition {
  id: string;
  space_id: string;
  version: number;
  progress_mode: "metric" | "linked_work";
}
interface StageRow {
  product_id: string;
  id: string;
  name: string;
  kind: ProductStage["kind"];
  ticket_id: string | null;
  ticket_key: string | null;
}
interface SourceRow extends Omit<ProductSource, "stageId"> {
  product_id: string;
  stage_id: string | null;
  secret_hash: string;
  owner_id: string;
}
export type OwnerCheck = (id: string, superadmin: boolean) => Promise<boolean>;
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
function definition(input: ProductDefinition): ProductDefinition {
  const goal = decimal(input.target);
  if (goal <= 0n) invalid("target", "The target must be positive");
  return {
    ...(input.progressMode ? { progressMode: input.progressMode } : {}),
    name: label(input.name, "name"),
    unit: label(input.unit, "unit", 32),
    metric: label(input.metric, "metric", 100),
    target: formatted(goal),
  };
}
function missing(): never {
  throw new AppError(404, "not_found", "Product or stage unavailable");
}
function sourceInfo(row: SourceRow): ProductSource {
  return { id: row.id, name: row.name, kind: row.kind, mode: row.mode, stageId: row.stage_id, state: row.state };
}

export function progressService(db: Database, keyPrefix: string, ownerCheck?: OwnerCheck) {
  const tickets = ticketService(db, keyPrefix);
  const access = tickets.access;
  const lock = isPostgresDatabase(db) ? " FOR UPDATE" : "";
  function flags(ctx: ViewerContext, spaceId: string) {
    const rights = effectiveSpaceRights(ctx.grants, ctx.superadmin, spaceId, ctx.policies.get(spaceId));
    const canManage = access.canPlan(ctx, spaceId);
    if (!rights.view?.includes("all")) return null;
    return { canManage, canConnect: canManage && rights.automation?.includes("all") === true };
  }
  function permission(viewer: UserRow, row: ProductRow, ctx: ViewerContext): ProductSummary {
    if (viewer.deactivatedAt !== null) throw forbidden("view");
    const rights = flags(ctx, row.space_id);
    if (!rights) missing();
    return {
      id: row.id,
      spaceId: row.space_id,
      name: row.name,
      unit: row.unit,
      metric: row.metric,
      target: row.target,
      version: row.version,
      progressMode: row.progress_mode,
      ...rights,
    };
  }
  async function load(viewer: UserRow, id: string, mode: "read" | "plan" | "automation" = "read") {
    const row = (await db
      .prepare("SELECT * FROM tracked_products WHERE id=?" + (mode === "read" ? "" : lock))
      .get(id)) as ProductRow | undefined;
    if (!row) missing();
    const ctx = await access.context(viewer);
    await requireVisibleSpace(db, viewer, row.space_id, ctx);
    const item = permission(viewer, row, ctx);
    if (mode !== "read" && !item.canManage) throw forbidden("plan");
    if (mode === "automation" && !item.canConnect) throw forbidden("automation");
    return { item, ctx };
  }
  async function visibleStages(viewer: UserRow, items: ProductSummary[], ctx: ViewerContext) {
    const visible = new Map<string, ProductStage[]>();
    if (!items.length) return visible;
    const rows = (await db
      .prepare(
        `SELECT s.product_id,s.id,s.kind,s.name,s.ticket_id,t.key AS ticket_key
      FROM ${jsonEach(db)}(?) j JOIN tracked_products p ON p.id=j.value
      JOIN product_stages s ON s.product_id=p.id
      LEFT JOIN tickets t ON t.id=s.ticket_id AND t.deleted_at IS NULL AND t.space_id=p.space_id AND ${visibleSql(viewer, "t.is_test")}
      ORDER BY s.created_at,s.id`,
      )
      .all(JSON.stringify(items.map((item) => item.id)))) as StageRow[];
    const rights = await access.evaluateMany(
      viewer,
      rows.flatMap((r) => (r.ticket_id && r.ticket_key ? [r.ticket_id] : [])),
      ctx,
    );
    for (const stage of rows) {
      if (stage.ticket_id && (!stage.ticket_key || rights.get(stage.ticket_id)?.level !== "full")) continue;
      const group = visible.get(stage.product_id) ?? [];
      group.push({ id: stage.id, kind: stage.kind, name: stage.name, ticketKey: stage.ticket_key });
      visible.set(stage.product_id, group);
    }
    return visible;
  }
  async function stages(viewer: UserRow, item: ProductSummary, ctx: ViewerContext) {
    return (await visibleStages(viewer, [item], ctx)).get(item.id) ?? [];
  }
  async function confirmStage(viewer: UserRow, item: ProductSummary, stageId: string | null, ctx: ViewerContext) {
    if (stageId === null) return;
    if (!(await stages(viewer, item, ctx)).some((s) => s.id === stageId)) missing();
  }
  async function append(
    userId: string,
    productId: string,
    stageId: string | null,
    sourceId: string | null,
    input: EntryInput,
  ) {
    // Caller holds the product row lock (or SQLite immediate transaction).
    const scope = sourceId ? "hook:" + sourceId : "user:" + userId;
    const fingerprint = digest(JSON.stringify([stageId, input.kind, input.body, input.amount, input.occurredAt]));
    const previous = (await db
      .prepare("SELECT id,payload_digest FROM product_entries WHERE product_id=? AND delivery_scope=? AND event_id=?")
      .get(productId, scope, input.eventId)) as { id: string; payload_digest: string } | undefined;
    if (previous) {
      if (previous.payload_digest !== fingerprint)
        throw new AppError(409, "conflict", "An event with different data already has this id");
      return { id: previous.id, repeated: true };
    }
    const id = randomUUID(),
      now = Date.now();
    await db
      .prepare(
        `INSERT INTO product_entries (id,product_id,stage_id,source_id,author_id,delivery_scope,event_id,payload_digest,body,kind,amount,occurred_at,received_at,sequence)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(max(sequence),0)+1 FROM product_entries WHERE product_id=?))`,
      )
      .run(
        id,
        productId,
        stageId,
        sourceId,
        userId,
        scope,
        input.eventId,
        fingerprint,
        input.body,
        input.kind,
        input.amount,
        input.occurredAt ?? now,
        now,
        productId,
      );
    return { id, repeated: false };
  }
  async function list(viewer: UserRow, provided?: ViewerContext) {
    const ctx = provided ?? (await access.context(viewer));
    const rows = (await db
      .prepare(
        `SELECT p.* FROM tracked_products p JOIN spaces s ON s.id=p.space_id WHERE ${visibleSql(viewer, "s.is_test")} ORDER BY lower(p.name),p.id`,
      )
      .all()) as ProductRow[];
    const items: ProductSummary[] = [];
    for (const row of rows) {
      if (flags(ctx, row.space_id)) items.push(permission(viewer, row, ctx));
    }
    return items;
  }
  /** Traverse only fully visible paths. Hidden stages and children cannot affect even the denominator. */
  async function linkedWork(viewer: UserRow, item: ProductSummary, visible: ProductStage[], ctx: ViewerContext) {
    const anchors = visible.flatMap((stage) => (stage.ticketKey ? [stage.ticketKey] : []));
    const seeds = anchors.length
      ? ((await db
          .prepare(
            `SELECT t.id FROM ${jsonEach(db)}(?) j JOIN tickets t ON t.key=j.value WHERE t.space_id=? AND t.deleted_at IS NULL`,
          )
          .all(JSON.stringify(anchors), item.spaceId)) as { id: string }[])
      : [];
    const seen = new Set(seeds.map((row) => row.id));
    let frontier = [...seen],
      completed = 0,
      total = 0;
    while (frontier.length) {
      const rows = (await db
        .prepare(
          `SELECT DISTINCT t.id,t.outcome,s.category FROM ${jsonEach(db)}(?) j
         JOIN ticket_parents p ON p.parent_id=j.value JOIN tickets t ON t.id=p.child_id
         JOIN scheme_statuses s ON s.id=t.status_id
         WHERE t.space_id=? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`,
        )
        .all(JSON.stringify(frontier), item.spaceId)) as { id: string; outcome: string | null; category: string }[];
      const candidates = rows.filter((row) => !seen.has(row.id));
      const rights = await access.evaluateMany(
        viewer,
        candidates.map((row) => row.id),
        ctx,
      );
      frontier = [];
      for (const row of candidates) {
        seen.add(row.id);
        if (rights.get(row.id)?.level !== "full") continue;
        frontier.push(row.id);
        total++;
        if (row.category === "done" && row.outcome !== null && row.outcome !== CANCELLED_OUTCOME) completed++;
      }
    }
    return {
      metric: "Linked work completed",
      unit: "%",
      target: "100",
      value: total ? String(Math.round((completed / total) * 10000) / 100) : null,
      series: [],
      linkedWork: { completed, total },
    };
  }
  async function overview(
    viewer: UserRow,
    id: string,
    before?: string,
    filter: { stage?: string; source?: string; entry?: string } = {},
  ): Promise<ProductOverview> {
    const { item, ctx } = await load(viewer, id);
    const visible = await stages(viewer, item, ctx);
    const allowed = new Set(visible.map((s) => s.id));
    const canSee = (r: { stage_id: string | null }) => r.stage_id === null || allowed.has(r.stage_id);
    // Work out the visible page using narrow rows first. A journal may contain
    // thousands of 4 KB notes, but the client gets at most 80 plus the focused one.
    const rows = (await db
      .prepare(
        "SELECT id,stage_id,source_id,kind,amount,occurred_at FROM product_entries WHERE product_id=? ORDER BY occurred_at,sequence",
      )
      .all(id)) as JournalRow[];
    const page = projectJournal(rows.filter(canSee), before, filter);
    const values = new Map(page.entries.map((e) => [e.id, e.value]));
    if (page.selected) values.set(page.selected.id, page.selected.value);
    const details = values.size
      ? ((await db
          .prepare(
            `SELECT e.id,e.stage_id,e.source_id,s.name AS source,u.name AS author,e.body,e.kind,e.amount,e.occurred_at,e.received_at
       FROM ${jsonEach(db)}(?) j JOIN product_entries e ON e.id=j.value
       LEFT JOIN users u ON u.id=e.author_id LEFT JOIN product_sources s ON s.id=e.source_id
       WHERE e.product_id=?`,
          )
          .all(JSON.stringify([...values.keys()]), id)) as (JournalRow & {
          body: string;
          source: string | null;
          author: string | null;
          received_at: number;
        })[])
      : [];
    const hydrated = new Map<string, ProgressEntry>();
    for (const entry of details)
      hydrated.set(entry.id, {
        id: entry.id,
        stageId: entry.stage_id,
        sourceId: entry.source_id,
        source: entry.source,
        author: entry.author,
        body: entry.body,
        kind: entry.kind,
        amount: entry.amount,
        value: values.get(entry.id) ?? null,
        occurredAt: new Date(entry.occurred_at).toISOString(),
        receivedAt: new Date(entry.received_at).toISOString(),
      });
    const read = ({ id }: { id: string }) => hydrated.get(id) ?? missing();
    const sources = item.canConnect
      ? (
          (await db
            .prepare("SELECT * FROM product_sources WHERE product_id=? ORDER BY created_at,id")
            .all(id)) as SourceRow[]
        )
          .filter(canSee)
          .map(sourceInfo)
      : [];
    return {
      ...item,
      stages: visible,
      sources,
      entries: page.entries.map(read),
      ...(page.selected ? { selected: read(page.selected) } : {}),
      nextCursor: page.nextCursor,
      value: page.value,
      series: page.series,
      ...(item.progressMode === "linked_work" ? await linkedWork(viewer, item, visible, ctx) : {}),
    };
  }
  async function verifiedSource(id: string, token: string, locked = false) {
    const row = (await db.prepare("SELECT * FROM product_sources WHERE id=?" + (locked ? lock : "")).get(id)) as
      | SourceRow
      | undefined;
    if (
      !row ||
      !token ||
      row.state !== "active" ||
      !timingSafeEqual(Buffer.from(row.secret_hash, "hex"), Buffer.from(digest(token), "hex"))
    )
      throw new AppError(401, "unauthenticated", "Invalid or inactive source");
    const owner = await orm(db).select().from(users).where(eq(users.id, row.owner_id)).get();
    if (!owner || owner.deactivatedAt !== null) throw forbidden("automation");
    return { row, owner };
  }

  return {
    list,
    overview,
    append,
    load,
    confirmStage,
    stages,
    async catalogue(viewer: UserRow) {
      const ctx = await access.context(viewer);
      const spaces = (await db.prepare(`SELECT id FROM spaces WHERE ${visibleSql(viewer, "is_test")}`).all()) as {
        id: string;
      }[];
      return {
        items: await list(viewer, ctx),
        creatableSpaceIds: spaces.filter((s) => flags(ctx, s.id)?.canManage).map((s) => s.id),
      };
    },
    async summaries(viewer: UserRow) {
      const ctx = await access.context(viewer);
      const items = await list(viewer, ctx);
      if (!items.length) return [];
      const visible = await visibleStages(viewer, items, ctx);
      const allowed = new Set([...visible.values()].flatMap((stages) => stages.map((stage) => stage.id)));
      const totals = new Map(items.map((item) => [item.id, measureProgress()]));
      // One projection for all accessible products. The dashboard never fetches
      // journal bodies, user names or source credentials.
      const rows = (await db
        .prepare(
          `SELECT e.product_id,e.id,e.stage_id,e.kind,e.amount,e.occurred_at
        FROM ${jsonEach(db)}(?) j JOIN product_entries e ON e.product_id=j.value
        WHERE e.amount IS NOT NULL ORDER BY e.product_id,e.occurred_at,e.sequence`,
        )
        .all(JSON.stringify(items.map((item) => item.id)))) as (Omit<JournalRow, "source_id"> & {
        product_id: string;
      })[];
      for (const row of rows) {
        if (!row.stage_id || allowed.has(row.stage_id)) totals.get(row.product_id)!.add(row);
      }
      return Promise.all(
        items.map(
          async (item): Promise<ProgressSummary> => ({
            ...item,
            ...totals.get(item.id)!.summary(),
            ...(item.progressMode === "linked_work"
              ? await linkedWork(viewer, item, visible.get(item.id) ?? [], ctx)
              : {}),
          }),
        ),
      );
    },
    async create(viewer: UserRow, spaceId: string, input: ProductDefinition) {
      const data = definition(input);
      return db
        .transaction(async () => {
          await requireVisibleSpace(db, viewer, spaceId);
          if (!flags(await access.context(viewer), spaceId)?.canManage) throw forbidden("plan");
          const id = randomUUID();
          await db
            .prepare(
              "INSERT INTO tracked_products (id,space_id,name,metric,unit,target,progress_mode,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            )
            .run(
              id,
              spaceId,
              data.name,
              data.metric,
              data.unit,
              data.target,
              data.progressMode ?? "metric",
              viewer.id,
              Date.now(),
            );
          await access.log(viewer, "product.create", { id, spaceId });
          return (await load(viewer, id)).item;
        })
        .immediate();
    },
    async update(viewer: UserRow, id: string, input: ProductDefinition & { version: number }) {
      const data = definition(input);
      return db
        .transaction(async () => {
          const { item } = await load(viewer, id, "plan");
          if (input.version !== item.version)
            throw new AppError(409, "conflict", "This product was changed. Refresh and retry.");
          // Linked reads expose percentage units. Retain the original journal definition
          // when editing the name, so switching back to measurements restores its units.
          if (item.progressMode === "linked_work" && (data.progressMode ?? item.progressMode) === "linked_work") {
            data.metric = item.metric;
            data.unit = item.unit;
            data.target = item.target;
          }
          if (
            (data.unit !== item.unit || data.metric !== item.metric) &&
            (await db
              .prepare("SELECT 1 FROM product_entries WHERE product_id=? AND amount IS NOT NULL LIMIT 1")
              .get(id))
          )
            invalid("unit", "A measured product retains its metric and units");
          await db
            .prepare(
              "UPDATE tracked_products SET name=?,metric=?,unit=?,target=?,progress_mode=?,version=version+1 WHERE id=?",
            )
            .run(
              data.name,
              data.metric,
              data.unit,
              data.target,
              data.progressMode ?? item.progressMode ?? "metric",
              id,
            );
          await access.log(viewer, "product.update", { id });
          return (await load(viewer, id)).item;
        })
        .immediate();
    },
    async stage(viewer: UserRow, id: string, input: CreateProductStage) {
      return db
        .transaction(async () => {
          const { item, ctx } = await load(viewer, id, "plan");
          const task = input.ticketKey ? await tickets.load(viewer, input.ticketKey, ctx) : null;
          if (task && task.row.space_id !== item.spaceId) missing();
          if (
            input.kind === "release" &&
            (!task || !(await db.prepare("SELECT 1 FROM ticket_types WHERE id=? AND key='epic'").get(task.row.type_id)))
          )
            invalid("ticketKey", "Choose an Epic from this space");
          const stageId = randomUUID();
          if (
            task &&
            (await db.prepare("SELECT 1 FROM product_stages WHERE product_id=? AND ticket_id=?").get(id, task.row.id))
          )
            throw new AppError(409, "conflict", "This ticket already marks a stage");
          await db
            .prepare(
              "INSERT INTO product_stages (id,product_id,name,kind,ticket_id,created_at,created_by) VALUES (?,?,?,?,?,?,?)",
            )
            .run(stageId, id, label(input.name, "name"), input.kind, task?.row.id ?? null, Date.now(), viewer.id);
          await access.log(viewer, "product.stage", { id, stageId });
          return { id: stageId };
        })
        .immediate();
    },
    async post(viewer: UserRow, id: string, input: ProductUpdate) {
      return db
        .transaction(async () => {
          const { item, ctx } = await load(viewer, id, "plan");
          const stageId = input.stageId ?? null;
          await confirmStage(viewer, item, stageId, ctx);
          const amount = input.value === undefined ? null : formatted(decimal(input.value));
          return append(viewer.id, id, stageId, null, {
            eventId: label(input.eventId, "eventId", 200),
            body: amount !== null && !input.body.trim() ? "" : label(input.body, "body", 4000),
            kind: amount === null ? "note" : "set",
            amount,
            occurredAt: null,
          });
        })
        .immediate();
    },
    async connect(viewer: UserRow, id: string, input: CreateProductSource) {
      return db
        .transaction(async () => {
          const { item, ctx } = await load(viewer, id, "automation");
          const stage = input.stageId ?? null;
          await confirmStage(viewer, item, stage, ctx);
          if ((input.kind === "git" && input.mode !== "note") || (input.kind === "sale" && input.mode !== "add"))
            invalid("mode", "Select an action supported by this source");
          const sourceId = randomUUID(),
            secret = "ytprogress_" + randomBytes(32).toString("base64url");
          const name = label(input.name, "name");
          await db
            .prepare(
              "INSERT INTO product_sources (id,product_id,stage_id,name,kind,mode,secret_hash,state,owner_id,created_at) VALUES (?,?,?,?,?,?,?,'active',?,?)",
            )
            .run(sourceId, id, stage, name, input.kind, input.mode, digest(secret), viewer.id, Date.now());
          await access.log(viewer, "product.source.create", { id, sourceId });
          return {
            secret,
            source: {
              id: sourceId,
              stageId: stage,
              name,
              kind: input.kind,
              mode: input.mode,
              state: "active" as const,
            },
          };
        })
        .immediate();
    },
    async state(viewer: UserRow, id: string, sourceId: string, state: ProductSource["state"]) {
      return db
        .transaction(async () => {
          const { item, ctx } = await load(viewer, id, "automation");
          const row = (await db
            .prepare("SELECT * FROM product_sources WHERE product_id=? AND id=?" + lock)
            .get(id, sourceId)) as SourceRow | undefined;
          if (!row) missing();
          await confirmStage(viewer, item, row.stage_id, ctx);
          if (row.state === "revoked" && state !== "revoked")
            throw new AppError(409, "conflict", "A revoked source cannot be reactivated");
          await db.prepare("UPDATE product_sources SET state=? WHERE id=?").run(state, sourceId);
          await access.log(viewer, "product.source.state", { id, sourceId, state });
          return { ...sourceInfo(row), state };
        })
        .immediate();
    },
    async ingest(id: string, secret: string, body: unknown) {
      const first = await verifiedSource(id, secret);
      const elevated = first.owner.role === "superadmin";
      if (ownerCheck) {
        let active;
        try {
          active = await ownerCheck(first.owner.id, elevated);
        } catch {
          throw new AppError(503, "identity_provider_error", "Cannot verify source owner");
        }
        if (!active) throw forbidden("automation");
      }
      const input = decodeEvent(first.row, body);
      return db
        .transaction(async () => {
          // Same lock order as source state changes. Recheck after the asynchronous directory call.
          await db.prepare("SELECT id FROM tracked_products WHERE id=?" + lock).get(first.row.product_id);
          const { row, owner } = await verifiedSource(id, secret, true);
          if (owner.role !== first.owner.role || row.owner_id !== first.owner.id) throw forbidden("automation");
          const { item, ctx } = await load(owner, row.product_id, "automation");
          await confirmStage(owner, item, row.stage_id, ctx);
          return append(owner.id, row.product_id, row.stage_id, row.id, input);
        })
        .immediate();
    },
  };
}
