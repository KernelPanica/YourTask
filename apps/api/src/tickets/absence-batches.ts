import { createHash } from "node:crypto";
import type { AbsenceBatchInput, Ticket } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { isUniqueViolation } from "../directory/common.js";
import { notifier, type NotifyEvent } from "../notifications/service.js";
import { tqlService } from "./tql-service.js";
import { ticketService } from "./service.js";
import {
  ABSENCE_REASON,
  ABSENCE_TYPE_ID,
  validateAbsencePeriod,
  canBatchAbsences,
  canManageAbsence,
  absenceAssignee,
  absencePeople,
} from "./absence.js";
type Snapshot = { key: string; version: number; startDate: string; endDate: string };
type Receipt = { kind: "absence-batch"; spaceId?: string; keys: string[]; snapshots: Snapshot[] };
export function absenceBatchService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  const fingerprint = (input: AbsenceBatchInput) =>
    "absence-batch:" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const prior = async (viewer: UserRow, id: string) =>
    (await db
      .prepare("SELECT fingerprint,result_keys FROM ticket_operations WHERE actor_id=? AND request_id=?")
      .get(viewer.id, id)) as { fingerprint: string; result_keys: string } | undefined;
  async function permission(viewer: UserRow, spaceId: string, kind?: "create" | "dates") {
    const rights = await tickets.access.spaceRights(viewer, spaceId);
    if (
      !(await canBatchAbsences(db, viewer)) ||
      !rights.has("view") ||
      (kind === "create"
        ? !rights.has("create")
        : kind === "dates"
          ? !(rights.has("edit") && rights.has("dates"))
          : !(rights.has("create") || (rights.has("edit") && rights.has("dates"))))
    )
      throw new AppError(403, "forbidden", "Absence management permission required");
  }
  async function replay(
    viewer: UserRow,
    input: AbsenceBatchInput,
    saved: { fingerprint: string; result_keys: string },
  ) {
    if (saved.fingerprint !== fingerprint(input))
      throw new AppError(409, "conflict", "Request id already belongs to another operation");
    const receipt = JSON.parse(saved.result_keys) as Receipt;
    const items = [];
    await permission(viewer, input.spaceId, input.kind);
    for (const key of receipt.keys) {
      const loaded = await tickets.load(viewer, key);
      if (loaded.row.space_id !== input.spaceId || loaded.row.type_id !== ABSENCE_TYPE_ID)
        throw new AppError(403, "forbidden", "Absence scope changed");
      const person = await absenceAssignee(db, loaded.row.id);
      if (!person || !(await canManageAbsence(db, viewer, person)))
        throw new AppError(403, "forbidden", "Person outside absence scope");
      if (input.kind === "dates") {
        tickets.requireRight(loaded.acc, "edit");
        tickets.requireRight(loaded.acc, "dates");
      }
      if (loaded.row.key !== key)
        throw new AppError(409, "conflict", "An absence was redirected; review it before replaying the batch");
      items.push(await tickets.get(viewer, key));
    }
    return { items, operationId: input.requestId, undoAvailable: receipt.snapshots.length > 0 };
  }
  async function perform(viewer: UserRow, input: AbsenceBatchInput) {
    await permission(viewer, input.spaceId, input.kind);
    if (!input.rows.length || input.rows.length > 100)
      throw new AppError(400, "validation_failed", "Choose 1–100 absence rows");
    const seen = new Set<string>();
    for (const row of input.rows) {
      validateAbsencePeriod(row.startDate, row.endDate);
      const key = "personId" in row ? `${row.personId}:${row.startDate}:${row.endDate}` : row.key.toUpperCase();
      if (seen.has(key)) throw new AppError(400, "validation_failed", "Duplicate absence rows require review");
      seen.add(key);
    }
    const items: Ticket[] = [],
      snapshots: Snapshot[] = [];
    if (input.kind === "create") {
      await tickets.requireCreate(viewer, input.spaceId);
      for (const row of input.rows)
        items.push(
          await tickets.create(viewer, {
            spaceId: input.spaceId,
            typeId: ABSENCE_TYPE_ID,
            title: "Absence",
            startDate: row.startDate,
            endDate: row.endDate,
            people: { assigneeIds: [row.personId] },
            values: { [ABSENCE_REASON]: row.reason ?? "" },
          }),
        );
    } else {
      const loaded = [];
      for (const row of input.rows) {
        const item = await tickets.load(viewer, row.key);
        tickets.requireRight(item.acc, "edit");
        tickets.requireRight(item.acc, "dates");
        if (
          item.row.type_id !== ABSENCE_TYPE_ID ||
          item.row.space_id !== input.spaceId ||
          item.row.key !== row.key.toUpperCase()
        )
          throw new AppError(400, "validation_failed", "Choose original absence keys from this space");
        if (item.row.version !== row.version)
          throw new AppError(409, "version_conflict", "An absence changed since preview");
        const before = await tickets.get(viewer, row.key);
        if (!before.startDate || !before.endDate)
          throw new AppError(403, "forbidden", "Absence dates must be readable for safe recovery");
        snapshots.push({
          key: before.key,
          version: before.version,
          startDate: before.startDate,
          endDate: before.endDate,
        });
        loaded.push(item.row);
      }
      await tickets.lockVersions(viewer, loaded);
      for (const row of input.rows)
        items.push(
          await tickets.update(viewer, row.key, {
            version: row.version,
            startDate: row.startDate,
            endDate: row.endDate,
          }),
        );
      for (const snapshot of snapshots) snapshot.version = items.find((item) => item.key === snapshot.key)!.version;
    }
    return { items, snapshots };
  }
  const service = {
    async options(viewer: UserRow, spaceId: string) {
      await permission(viewer, spaceId);
      return { typeId: ABSENCE_TYPE_ID };
    },
    async selection(viewer: UserRow, spaceId: string, query: string) {
      await permission(viewer, spaceId, "dates");
      const parsed = await tql.parse(query);
      const type = {
        kind: "cond" as const,
        field: "type",
        op: "=" as const,
        value: { kind: "string" as const, text: ABSENCE_TYPE_ID },
      };
      const people = await absencePeople(db, viewer);
      if (!people.length) return { items: [] };
      const personScope = {
        kind: "cond" as const,
        field: "assignee",
        op: "in" as const,
        values: people.map((id) => ({ kind: "string" as const, text: id })),
      };
      parsed.where = { kind: "and", items: [...(parsed.where ? [parsed.where] : []), type, personScope] };
      const found = await tql.match(viewer, parsed, { spaceId, fullOnly: true, page: { offset: 0, limit: 101 } });
      if (found.total > 100)
        throw new AppError(422, "validation_failed", "Choose no more than 100 absences; narrow the filter");
      const items = [];
      for (const id of found.ids) {
        const loaded = await tickets.load(viewer, id);
        const person = await absenceAssignee(db, loaded.row.id);
        if (
          !person ||
          !(await canManageAbsence(db, viewer, person)) ||
          !loaded.acc.rights.has("edit") ||
          !loaded.acc.rights.has("dates")
        )
          continue;
        const card = await tickets.get(viewer, id);
        if (!card.startDate || !card.endDate)
          throw new AppError(403, "forbidden", "Dates must be readable for bulk recovery");
        items.push({
          key: card.key,
          title: card.title,
          version: card.version,
          startDate: card.startDate,
          endDate: card.endDate,
        });
      }
      return { items };
    },
    async preview(viewer: UserRow, input: AbsenceBatchInput) {
      const rollback = {};
      let result: { items: Ticket[]; snapshots: Snapshot[] } | undefined;
      try {
        await notifier(db).enter([], () =>
          db.transaction(async () => {
            result = await perform(viewer, input);
            throw rollback;
          })(),
        );
      } catch (error) {
        if (error !== rollback) throw error;
      }
      return {
        kind: input.kind,
        count: result!.items.length,
        days: input.rows.map((row) => Math.round((Date.parse(row.endDate) - Date.parse(row.startDate)) / 86400000) + 1),
        writes: false,
        undoAvailable: input.kind === "dates",
      };
    },
    async apply(viewer: UserRow, input: AbsenceBatchInput) {
      try {
        return await db.transaction(async () => {
          const saved = await prior(viewer, input.requestId);
          if (saved) return replay(viewer, input, saved);
          const events: NotifyEvent[] = [];
          const { items, snapshots } = await notifier(db).enter(events, () => perform(viewer, input));
          const receipt: Receipt = {
            kind: "absence-batch",
            spaceId: input.spaceId,
            keys: items.map((item) => item.key),
            snapshots,
          };
          await db
            .prepare(
              "INSERT INTO ticket_operations(actor_id,request_id,fingerprint,result_key,result_keys) VALUES(?,?,?,?,?)",
            )
            .run(viewer.id, input.requestId, fingerprint(input), items[0]!.key, JSON.stringify(receipt));
          await notifier(db).flush(events, { dispatch: false });
          return { items, operationId: input.requestId, undoAvailable: snapshots.length > 0 };
        })();
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const saved = await prior(viewer, input.requestId);
        if (!saved) throw error;
        return replay(viewer, input, saved);
      }
    },
    async undo(viewer: UserRow, id: string) {
      return db.transaction(async () => {
        const saved = await prior(viewer, id);
        if (!saved || !saved.fingerprint.startsWith("absence-batch:"))
          throw new AppError(404, "not_found", "Absence batch not found");
        const receipt = JSON.parse(saved.result_keys) as Receipt;
        if (!receipt.snapshots.length)
          throw new AppError(
            409,
            "conflict",
            "Created absences must be reviewed and archived individually; history is preserved",
          );
        if (!receipt.spaceId)
          throw new AppError(409, "conflict", "Review this legacy batch individually before recovery");
        await permission(viewer, receipt.spaceId, "dates");
        const already = await prior(viewer, `undo:${id}`);
        if (already && already.fingerprint !== "absence-undo")
          throw new AppError(409, "conflict", "Undo request id belongs to another operation");
        const items: Ticket[] = [];
        const loaded = [];
        for (const snapshot of receipt.snapshots) {
          const item = await tickets.load(viewer, snapshot.key);
          if (item.row.space_id !== receipt.spaceId)
            throw new AppError(409, "conflict", "Absence space changed; review before recovery");
          const person = await absenceAssignee(db, item.row.id);
          if (item.row.type_id !== ABSENCE_TYPE_ID || !person || !(await canManageAbsence(db, viewer, person)))
            throw new AppError(403, "forbidden", "Person outside absence scope");
          tickets.requireRight(item.acc, "dates");
          tickets.requireRight(item.acc, "edit");
          if (item.row.key !== snapshot.key) throw new AppError(409, "conflict", "An absence was redirected");
          if (!already && item.row.version !== snapshot.version)
            throw new AppError(409, "version_conflict", "An absence changed; review its history before recovery");
          loaded.push(item.row);
        }
        if (already) {
          for (const snapshot of receipt.snapshots) items.push(await tickets.get(viewer, snapshot.key));
          return { items };
        }
        await tickets.lockVersions(viewer, loaded);
        const events: NotifyEvent[] = [];
        await notifier(db).enter(events, async () => {
          for (const snapshot of receipt.snapshots)
            items.push(
              await tickets.update(viewer, snapshot.key, {
                version: snapshot.version,
                startDate: snapshot.startDate,
                endDate: snapshot.endDate,
              }),
            );
        });
        await db
          .prepare(
            "INSERT INTO ticket_operations(actor_id,request_id,fingerprint,result_key,result_keys) VALUES(?,?,?,?,?)",
          )
          .run(viewer.id, `undo:${id}`, "absence-undo", items[0]!.key, JSON.stringify(items.map((item) => item.key)));
        await notifier(db).flush(events, { dispatch: false });
        return { items };
      })();
    },
  };
  return service;
}
