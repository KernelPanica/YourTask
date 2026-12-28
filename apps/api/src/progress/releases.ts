import { createHash } from "node:crypto";
import {
  CANCELLED_OUTCOME,
  canTransition,
  type ReleaseAction,
  type ReleaseComposition,
  type ConfirmRelease,
} from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { ticketService } from "../tickets/service.js";
import { linkService } from "../tickets/links.js";
import { assertTicketRequirements } from "../tickets/ticket-requirements.js";
import { invalid, label } from "./journal.js";
import type { progressService } from "./service.js";

type Ledger = ReturnType<typeof progressService>;
interface ReleaseRow {
  stage_id: string;
  previous_id: string | null;
  confirmed_at: number;
  confirmed_by: string;
  event_id: string;
  request_digest: string;
  plan_type_id: string;
  entry_id: string;
}
interface Delta {
  ticket_id: string;
  ticket_version: number;
  action: Exclude<ReleaseAction, "carry">;
}
type Choice = { planTypeId?: string; previousStageId?: string };
interface Candidate {
  id: string;
  key: string;
  title: string;
  version: number;
}
function fingerprint(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function missing(): never {
  throw new AppError(404, "not_found", "Release not available");
}
function conflict(): never {
  throw new AppError(409, "conflict", "Release data changed. Review the composition again.");
}

/** Rebuild the selected release from the confirmed deltas only. Ordinary links can
 * change independently and never modify the membership of a confirmed release. */
function lineage(current: string | null, history: Map<string, ReleaseRow>, visible: Set<string>) {
  const ids: string[] = [];
  const seen = new Set<string>();
  while (current) {
    const row = history.get(current);
    if (!row || !visible.has(current)) missing();
    if (seen.has(current)) conflict();
    seen.add(current);
    ids.push(current);
    current = row.previous_id;
  }
  return ids.reverse();
}

export function releaseService(db: Database, keyPrefix: string, ledger: Ledger) {
  const tickets = ticketService(db, keyPrefix);
  const links = linkService(db, tickets);

  async function compose(viewer: UserRow, id: string, stageId: string, choice: Choice, write = false) {
    const { item, ctx } = await ledger.load(viewer, id, write ? "plan" : "read");
    const stages = (await ledger.stages(viewer, item, ctx)).filter((s) => s.kind === "release");
    const stage = stages.find((s) => s.id === stageId);
    if (!stage?.ticketKey) missing();
    const active = new Set(stages.map((s) => s.id));
    const epic = await tickets.load(viewer, stage.ticketKey, ctx);
    const releases = (await db
      .prepare("SELECT * FROM product_releases WHERE product_id=? ORDER BY confirmed_at DESC")
      .all(id)) as ReleaseRow[];
    const byId = new Map(releases.map((row) => [row.stage_id, row]));
    const confirmed = byId.get(stageId);
    const previousId = confirmed ? confirmed.previous_id : (choice.previousStageId ?? null);
    const planTypeId = confirmed ? confirmed.plan_type_id : (choice.planTypeId ?? null);
    const chain = lineage(confirmed ? stageId : previousId, byId, active);
    const base = new Map<string, Delta>();
    // Do not fetch unrelated releases or all historical card bodies.
    if (chain.length) {
      const changes = new Map<string, Delta[]>();
      for (let i = 0; i < chain.length; i += 400) {
        const ids = chain.slice(i, i + 400);
        const rows = (await db
          .prepare(`SELECT * FROM product_release_changes WHERE stage_id IN (${ids.map(() => "?").join(",")})`)
          .all(...ids)) as (Delta & { stage_id: string })[];
        for (const row of rows) {
          const group = changes.get(row.stage_id) ?? [];
          group.push(row);
          changes.set(row.stage_id, group);
        }
      }
      for (const step of chain)
        for (const row of changes.get(step) ?? []) {
          if (row.action === "exclude" && step !== stageId) base.delete(row.ticket_id);
          else base.set(row.ticket_id, row);
        }
    }
    const planned = new Set<string>();
    if (!confirmed && planTypeId) {
      const plan = (await links.types(viewer, "t.id=?", planTypeId))[0];
      if (!plan) invalid("planTypeId", "Choose an available link type");
      const rows = (await db
        .prepare(
          `SELECT from_id,to_id FROM ticket_links WHERE type_id=? AND (to_id=?${plan.symmetric ? " OR from_id=?" : ""}) ORDER BY id`,
        )
        .all(planTypeId, epic.row.id, ...(plan.symmetric ? [epic.row.id] : []))) as {
        from_id: string;
        to_id: string;
      }[];
      for (const row of rows) planned.add(row.from_id === epic.row.id ? row.to_id : row.from_id);
    }
    const ids = [...new Set([...base.keys(), ...planned])].sort();
    const visible: Candidate[] = [];
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      const rows = (await db
        .prepare(
          `SELECT id,key,title,version FROM tickets WHERE id IN (${part.map(() => "?").join(",")}) AND deleted_at IS NULL AND ${visibleSql(viewer, "is_test")} ORDER BY id`,
        )
        .all(...part)) as Candidate[];
      const rights = await tickets.access.evaluateMany(
        viewer,
        rows.map((r) => r.id),
        ctx,
      );
      visible.push(...rows.filter((r) => rights.get(r.id)?.level === "full"));
    }
    if (write) {
      if (visible.length !== ids.length) conflict();
      await tickets.lockVersions(viewer, [epic.row, ...visible]);
    }
    const cards = visible
      .map((row) => {
        const prior = base.get(row.id);
        let action: ReleaseAction = "carry";
        if (confirmed && prior && "stage_id" in prior && prior.stage_id === stageId) action = prior.action;
        if (!confirmed && planned.has(row.id)) action = prior ? "update" : "include";
        return {
          key: row.key,
          title: row.title,
          version: confirmed && prior ? prior.ticket_version : row.version,
          action,
        };
      })
      .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
    const canConfirm =
      !confirmed &&
      item.canManage &&
      epic.acc.rights.has("status") &&
      epic.acc.rights.has("edit") &&
      epic.row.archived_at === null &&
      visible.length === ids.length &&
      Boolean(await db.prepare("SELECT 1 FROM ticket_types WHERE id=? AND key='epic'").get(epic.row.type_id));
    const scheme = await tickets.schemeFor(viewer, epic.row);
    const done = scheme.statuses.find((s) => s.id === epic.row.status_id)?.category === "done";
    const outcomes = canConfirm
      ? scheme.statuses
          .filter(
            (s) =>
              s.category === "done" &&
              (done ? s.id === epic.row.status_id : canTransition(scheme, epic.row.status_id, s.id)),
          )
          .map((s) => ({
            statusId: s.id,
            name: s.name,
            values: s.outcomes.filter((key) => key !== CANCELLED_OUTCOME && (!done || epic.row.outcome === key)),
          }))
          .filter((s) => s.values.length)
      : [];
    const snapshot =
      canConfirm && planTypeId
        ? fingerprint([
            id,
            stageId,
            previousId,
            planTypeId,
            epic.row.version,
            cards.map((c) => [c.key, c.version, c.action]),
          ])
        : null;
    const result: ReleaseComposition = {
      stage,
      confirmedAt: confirmed ? new Date(confirmed.confirmed_at).toISOString() : null,
      planTypeId,
      previousStageId: previousId,
      availableBases: stages.filter((s) => s.id !== stageId && byId.has(s.id)),
      cards,
      canConfirm,
      snapshot,
      outcomes,
    };
    return { result, epic, confirmed, visible, done, scheme };
  }
  return {
    async inspect(viewer: UserRow, id: string, stageId: string, choice: Choice) {
      return (await compose(viewer, id, stageId, choice)).result;
    },
    async publish(viewer: UserRow, id: string, stageId: string, input: ConfirmRelease) {
      const excluded = new Set(input.excludedKeys);
      const eventId = label(input.eventId, "eventId", 120);
      const requestId = fingerprint([
        input.planTypeId,
        input.previousStageId ?? null,
        input.snapshot,
        [...excluded].sort(),
        input.statusId,
        input.outcome,
        eventId,
      ]);
      return db
        .transaction(async () => {
          // Lock the stage's product before reading the Epic; revision locks on the
          // tickets are shared with link mutations. Re-read links under these locks.
          await ledger.load(viewer, id, "plan");
          const initial = await compose(viewer, id, stageId, input, true);
          if (initial.confirmed) {
            if (initial.confirmed.confirmed_by !== viewer.id || initial.confirmed.request_digest !== requestId)
              conflict();
            return { entryId: initial.confirmed.entry_id, repeated: true };
          }
          const { result, epic, visible, done, scheme } = await compose(viewer, id, stageId, input);
          if (!result.canConfirm) throw new AppError(403, "forbidden", "Release confirmation is not available");
          if (!result.snapshot || result.snapshot !== input.snapshot || initial.result.snapshot !== result.snapshot)
            conflict();
          if (
            input.excludedKeys.length !== excluded.size ||
            [...excluded].some((key) => !result.cards.some((c) => c.key === key))
          )
            invalid("excludedKeys", "Choose only present tickets");
          if (!result.outcomes.some((o) => o.statusId === input.statusId && o.values.includes(input.outcome)))
            invalid("outcome", "Choose a permitted completion status and outcome");
          if (done) {
            const target = scheme.statuses.find((s) => s.id === input.statusId)!;
            await assertTicketRequirements(
              db,
              tickets.access,
              target,
              { ...(await tickets.snapshot(epic.row)), outcome: input.outcome },
              viewer,
            );
          } else {
            await tickets.transition(viewer, epic.row.key, {
              version: epic.row.version,
              statusId: input.statusId,
              outcome: input.outcome,
            });
          }
          const entry = await ledger.append(viewer.id, id, stageId, null, {
            eventId: "release:" + stageId + ":" + eventId,
            body: result.stage.name,
            kind: "release",
            amount: null,
            occurredAt: null,
          });
          if (entry.repeated) conflict();
          await db
            .prepare(
              `INSERT INTO product_releases(stage_id,product_id,previous_id,plan_type_id,confirmed_at,confirmed_by,event_id,request_digest,entry_id) VALUES(?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              stageId,
              id,
              input.previousStageId ?? null,
              input.planTypeId,
              Date.now(),
              viewer.id,
              eventId,
              requestId,
              entry.id,
            );
          const index = new Map(visible.map((c) => [c.key, c]));
          const save = db.prepare(
            "INSERT INTO product_release_changes(stage_id,ticket_id,ticket_version,action) VALUES(?,?,?,?)",
          );
          for (const card of result.cards) {
            const action = excluded.has(card.key) ? "exclude" : card.action;
            if (action !== "carry") await save.run(stageId, index.get(card.key)!.id, card.version, action);
          }
          await tickets.access.log(viewer, "product.release", { id, stageId });
          return { entryId: entry.id, repeated: false };
        })
        .immediate();
    },
  };
}
