import { spaceDeletionInventory } from "../spaces/inventory.js";
import type { TrashService } from "../tickets/trash.js";
import { randomUUID } from "node:crypto";
import {
  CONSOLIDATION_SELECTION_LIMIT as SELECTION_LIMIT,
  atomicPackageResult,
  type ConsolidationCommand,
  type ConsolidationPackageResult,
  type Ticket,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { AppError } from "../errors.js";
import { ticketService, type TicketRow } from "../tickets/service.js";
import { operationService } from "../tickets/operations.js";
import { hierarchyService } from "../tickets/hierarchy.js";
import { tqlService } from "../tickets/tql-service.js";
import { notifier, type NotifyEvent } from "../notifications/service.js";
import { inAutomationContext } from "../automations/service.js";
import { currentActor } from "./state.js";
import { capture, graph, audience, digest, securityDigest, restore, type State, lockPackageTables } from "./state.js";
import { jsonEach } from "../db/product-sql.js";
type Plan = {
  id: string;
  actor_id: string;
  state: string;
  command: string;
  ticket_ids: string;
  before_state: string;
  after_state: string | null;
  result: string | null;
  security_digest: string;
  expires_at: number;
};
type Selection = { ids: string[]; versions: Record<string, number> };
type Attempt = {
  command?: ConsolidationCommand;
  selection?: Selection;
  rows?: { id: string; key: string; version: number }[];
};
const fail = (detail: string): never => {
  throw new AppError(409, "conflict", detail);
};
export function consolidationService(
  db: Database,
  keyPrefix: string,
  trash?: () => Pick<TrashService, "trash" | "restore">,
) {
  const tickets = ticketService(db, keyPrefix),
    operations = operationService(db, tickets),
    hierarchy = hierarchyService(db, tickets),
    tql = tqlService(db, tickets);
  async function raw(viewer: UserRow, key: string) {
    const row = (await db.prepare("SELECT * FROM tickets WHERE id=? OR key=?").get(key, key.toUpperCase())) as
      | TicketRow
      | undefined;
    if (!row || (row.is_test && !viewer.isTest)) throw new AppError(404, "not_found", "Ticket not found");
    const acc = await tickets.access.evaluate(viewer, row.id);
    if (acc.level !== "full")
      throw new AppError(403, "forbidden", "Complete access to the selected objects is required");
    tickets.requireRight(acc, "bulk");
    return { row, acc };
  }
  function validate(command: ConsolidationCommand) {
    const invalid = (detail: string): never => {
      throw new AppError(400, "validation_failed", detail);
    };
    if (!command || typeof command !== "object" || !command.selection || !command.action)
      invalid("Choose a selection and action");
    const s = command.selection,
      a = command.action;
    if (
      typeof s.includeDescendants !== "boolean" ||
      (s.expectedDigest !== undefined &&
        (typeof s.expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(s.expectedDigest))) ||
      (s.keys !== undefined &&
        (!Array.isArray(s.keys) ||
          s.keys.length > SELECTION_LIMIT ||
          s.keys.some((key) => typeof key !== "string" || key.length > 100))) ||
      (s.query !== undefined && (typeof s.query !== "string" || s.query.length > 4000)) ||
      (s.excludeKeys !== undefined &&
        (!Array.isArray(s.excludeKeys) ||
          s.excludeKeys.length > SELECTION_LIMIT ||
          s.excludeKeys.some((key) => typeof key !== "string"))) ||
      (s.sourceSpaceIds !== undefined &&
        (!Array.isArray(s.sourceSpaceIds) ||
          s.sourceSpaceIds.length > 20 ||
          s.sourceSpaceIds.some((id) => typeof id !== "string")))
    )
      invalid("Invalid bounded selection");
    if (
      [Boolean(s.keys?.length), s.query !== undefined, Boolean(s.sourceSpaceIds?.length)].filter(Boolean).length !== 1
    )
      invalid("Choose exactly one explicit selection source");
    switch (a.kind) {
      case "transfer":
        if (
          typeof a.targetSpaceId !== "string" ||
          !a.targetSpaceId ||
          typeof a.reason !== "string" ||
          !a.statusMap ||
          typeof a.statusMap !== "object" ||
          Object.values(a.statusMap).some((id) => typeof id !== "string")
        )
          invalid("Choose a destination, mappings and reason");
        break;
      case "merge":
        if (
          !Array.isArray(a.groups) ||
          !a.groups.length ||
          a.groups.length > 50 ||
          a.groups.some(
            (group) =>
              typeof group.masterKey !== "string" ||
              !Array.isArray(group.duplicateKeys) ||
              !group.duplicateKeys.length ||
              group.duplicateKeys.some((key) => typeof key !== "string"),
          ) ||
          typeof a.preserveAllSourceContent !== "boolean"
        )
          invalid("Choose explicit disjoint duplicate groups");
        break;
      case "clone":
        if (typeof a.children !== "boolean" || typeof a.links !== "boolean") invalid("Choose clone options explicitly");
        break;
      case "edit":
        if (
          a.statusTargets !== undefined &&
          (!Array.isArray(a.statusTargets) ||
            a.statusTargets.length > SELECTION_LIMIT ||
            a.statusTargets.some(
              (group) =>
                !group ||
                !Array.isArray(group.keys) ||
                !group.keys.length ||
                group.keys.length > SELECTION_LIMIT ||
                group.keys.some((key) => typeof key !== "string") ||
                typeof group.status !== "string" ||
                !group.status.trim() ||
                (group.outcome !== undefined && typeof group.outcome !== "string"),
            ))
        )
          invalid("Choose bounded explicit status targets");
        if (
          !a.patch ||
          typeof a.patch !== "object" ||
          Array.isArray(a.patch) ||
          Object.keys(a.patch).some(
            (key) => !["values", "status", "outcome", "priority", "assigneeIds", "watcherIds"].includes(key),
          )
        )
          invalid("Choose supported fields");
        break;
      case "parents":
        if (!["add", "remove", "replace"].includes(a.mode) || (a.parentKey !== null && typeof a.parentKey !== "string"))
          invalid("Choose a parent operation");
        break;
      case "archive":
        if (!["done", "postponed", "unmarked"].includes(a.reason)) invalid("Choose an archive reason");
        break;
      case "trash":
        if (!["keep", "delete", "grandparent", "relink"].includes(a.children))
          invalid("Choose what happens to children");
        break;
      case "restore":
      case "unarchive":
        break;
      default:
        invalid("Unsupported package action");
    }
  }
  async function select(viewer: UserRow, command: ConsolidationCommand): Promise<Selection> {
    validate(command);
    let ids: string[] = [];
    const s = command.selection;
    const excluded = new Set((s.excludeKeys ?? []).map((key) => key.toUpperCase()));
    if (s.keys?.length)
      for (const key of [...new Set(s.keys.map((key) => key.toUpperCase()))]) {
        if (!s.includeDescendants && excluded.has(key)) continue;
        ids.push((await raw(viewer, key)).row.id);
      }
    else if (s.query !== undefined) {
      const result = await tql.match(viewer, await tql.parse(s.query), {
        fullOnly: true,
        page: { offset: 0, limit: SELECTION_LIMIT + excluded.size + 1 },
      });
      if (result.total > SELECTION_LIMIT + excluded.size)
        fail(
          `Selection exceeds ${SELECTION_LIMIT} tickets after bounded exclusions; narrow the filter before confirming`,
        );
      ids = result.ids;
    } else if (s.sourceSpaceIds?.length) {
      for (const spaceId of s.sourceSpaceIds) {
        const rights = await tickets.access.spaceRights(viewer, spaceId);
        if (!rights.has("grant"))
          throw new AppError(403, "forbidden", "Space administration is required to inventory all contents");
        const rows = (await db.prepare("SELECT id FROM tickets WHERE space_id=?").all(spaceId)) as { id: string }[];
        ids.push(...rows.map((row) => row.id));
      }
    }
    ids = [...new Set(ids)];
    if (s.includeDescendants) ids = await tickets.tree.subtree(ids);
    if (ids.length > SELECTION_LIMIT + excluded.size)
      fail(`Selection exceeds ${SELECTION_LIMIT} objects after descendant expansion; narrow the package explicitly`);
    const selected = [];
    const versions: Record<string, number> = {};
    for (const id of ids) {
      const item = await raw(viewer, id);
      if (excluded.has(item.row.key)) continue;
      if (await db.prepare("SELECT source_id FROM ticket_redirects WHERE source_id=?").get(item.row.id))
        fail("An included key is a retained redirect; review its survivor or explicitly exclude the tombstone");
      selected.push(id);
      versions[id] = item.row.version;
    }
    if (!selected.length || selected.length > SELECTION_LIMIT)
      fail("Choose 1–200 distinct permitted objects after exclusions");
    selected.sort();
    if (s.expectedDigest && s.expectedDigest !== digest(selected))
      fail(
        "Matching membership changed since the selection was displayed; review the new keys and exclusions before previewing",
      );
    return { ids: selected, versions };
  }
  async function checkRows(viewer: UserRow, selection: Selection, kind: ConsolidationCommand["action"]["kind"]) {
    const rows = [];
    for (const id of selection.ids) {
      const item = await raw(viewer, id);
      if (item.row.purged_at !== null) fail("Permanently deleted tickets cannot be included in a package");
      if (item.row.version !== selection.versions[id]) fail("A reviewed ticket changed; create a new preview");
      rows.push(item.row);
    }
    await tickets.lockVersions(
      viewer,
      rows,
      kind === "transfer" || kind === "restore" ? "reviewed-with-trash" : "live",
    );
    return rows;
  }
  async function prove(viewer: UserRow, ids: string[]) {
    for (const id of ids) {
      const item = await raw(viewer, id);
      const masks = await tickets.access.maskedFieldsFor(new Map([["actor", item.acc.profiles]]));
      if (viewer.role !== "superadmin" && (masks.get("actor")?.size ?? 0) > 0)
        throw new AppError(403, "forbidden", "Hidden fields require a separate safe review");
    }
    return audience(db, tickets, ids);
  }
  async function transfer(
    viewer: UserRow,
    rows: TicketRow[],
    action: Extract<ConsolidationCommand["action"], { kind: "transfer" }>,
  ) {
    if (!action.reason.trim())
      throw new AppError(400, "validation_failed", "Provide the reason for the reviewed space transfer");
    await tickets.requireCreate(viewer, action.targetSpaceId);
    const ctx = await tickets.access.context(viewer);
    const targetRights = await tickets.access.spaceRights(viewer, action.targetSpaceId, ctx);
    if (!targetRights.has("bulk")) throw new AppError(403, "forbidden", "Bulk access to the destination is required");
    const before = await audience(
      db,
      tickets,
      rows.map((row) => row.id),
    );
    const settings = (await db.prepare("SELECT max_space_bytes FROM attachment_settings WHERE id=1").get()) as {
      max_space_bytes: number;
    };
    const current = (await db
      .prepare(
        "SELECT coalesce(sum(a.size),0) AS n FROM attachments a JOIN tickets t ON t.id=a.ticket_id WHERE t.space_id=?",
      )
      .get(action.targetSpaceId)) as { n: number };
    let movedBytes = 0;
    for (const row of rows) {
      const acc = await tickets.access.evaluate(viewer, row.id);
      tickets.requireRight(acc, "move");
      tickets.requireRight(acc, "edit");
      if (await db.prepare("SELECT source_id FROM ticket_redirects WHERE source_id=?").get(row.id))
        fail("Redirect tombstones remain in their original space and must be preserved");
      const scheme = await tickets.schemeFor(viewer, { ...row, space_id: action.targetSpaceId });
      const targetId = action.statusMap[row.status_id] ?? row.status_id;
      const status = scheme.statuses.find((status) => status.id === targetId);
      if (!status) throw new AppError(409, "conflict", "A source status has no explicit destination mapping");
      const original = (await db.prepare("SELECT category FROM scheme_statuses WHERE id=?").get(row.status_id)) as {
        category: string;
      };
      if (status.category !== original.category)
        fail("Space transfer cannot manufacture a workflow transition or completion");
      if (row.outcome && !status.outcomes.includes(row.outcome) && row.outcome !== "duplicate")
        fail("The destination status cannot preserve the existing outcome");
      if (targetId !== row.status_id && !acc.archiveAdmin)
        throw new AppError(403, "forbidden", "Administrative status mapping requires space administration");
      if (row.space_id !== action.targetSpaceId)
        movedBytes += Number(
          (
            (await db.prepare("SELECT coalesce(sum(size),0) AS n FROM attachments WHERE ticket_id=?").get(row.id)) as {
              n: number;
            }
          ).n,
        );
      await db
        .prepare(
          "UPDATE tickets SET space_id=?,status_id=?,version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?",
        )
        .run(action.targetSpaceId, targetId, viewer.id, Date.now(), row.id, row.version);
      await tickets.history.record(row.id, tickets.actorOf(viewer, action.reason), [
        {
          field: "space_transfer",
          from: { raw: row.space_id, text: row.space_id },
          to: { raw: action.targetSpaceId, text: action.targetSpaceId },
        },
        ...(targetId === row.status_id
          ? []
          : [
              {
                field: "space_transfer_status",
                from: { raw: row.status_id, text: row.status_id },
                to: { raw: targetId, text: targetId },
              },
            ]),
      ]);
      if (!row.deleted_at) await tickets.assertRequirements(status, await tickets.get(viewer, row.id), viewer);
    }
    if (Number(current.n) + movedBytes > Number(settings.max_space_bytes))
      fail("Destination attachment quota would be exceeded");
    const after = await audience(
      db,
      tickets,
      rows.map((row) => row.id),
    );
    if (digest(before) !== digest(after))
      fail(
        "Source and destination permissions differ; configure and review ACL separately, without granting automatically",
      );
    await tickets.numbering.renumber(
      {
        tickets: rows.map((row) => row.id),
        spaces: [...new Set([...rows.map((row) => row.space_id), action.targetSpaceId])],
      },
      { kind: "moved", key: rows[0]!.key },
    );
    return rows.map((row) => row.key);
  }
  async function perform(viewer: UserRow, command: ConsolidationCommand, selection: Selection, requestId: string) {
    const rows = await checkRows(viewer, selection, command.action.kind),
      action = command.action;
    const involved = [
      ...new Set([...rows.map((row) => row.space_id), ...(action.kind === "transfer" ? [action.targetSpaceId] : [])]),
    ];
    const each = jsonEach(db),
      encoded = JSON.stringify(involved);
    const automatic = await db
      .prepare(
        `SELECT id FROM automation_rules WHERE enabled=1 AND space_id IN(SELECT value FROM ${each}(?)) UNION ALL SELECT id FROM automation_schedules WHERE enabled=1 AND trigger_kind='event' AND space_id IN(SELECT value FROM ${each}(?)) LIMIT 1`,
      )
      .get(encoded, encoded);
    if (automatic)
      fail(
        "Enabled event automations need an explicit side-effect preservation plan; no rules were disabled and no data was changed",
      );
    if (action.kind === "transfer") return transfer(viewer, rows, action);
    if (action.kind === "edit") {
      const targetKeys = new Set<string>();
      for (const group of action.statusTargets ?? []) {
        if (!group.keys?.length || !group.status?.trim()) fail("Choose explicit status targets and keys");
        for (const key of group.keys) {
          const normalized = key.toUpperCase();
          if (targetKeys.has(normalized) || !rows.some((r) => r.key === normalized))
            fail("Status target groups must be disjoint and included in the exact reviewed selection");
          targetKeys.add(normalized);
        }
      }
      if (!Object.keys(action.patch).length && !action.dates && !action.tags && !targetKeys.size)
        fail("Choose at least one concrete edit");
      let changed = await tickets.bulk(viewer, {
        ...action.patch,
        keys: rows.map((row) => row.key),
        versions: Object.fromEntries(rows.map((row) => [row.key, row.version])),
      });
      for (const group of action.statusTargets ?? []) {
        const current = await Promise.all(group.keys.map((key) => tickets.get(viewer, key)));
        const transitioned = await tickets.bulk(viewer, {
          keys: current.map((card) => card.key),
          versions: Object.fromEntries(current.map((card) => [card.key, card.version])),
          status: group.status,
          ...(group.outcome ? { outcome: group.outcome as "done" } : {}),
        });
        const byKey = new Map(transitioned.map((card) => [card.key, card]));
        changed = changed.map((card) => byKey.get(card.key) ?? card);
      }
      if (action.dates || action.tags)
        for (const card of changed)
          await tickets.update(viewer, card.key, {
            version: card.version,
            ...action.dates,
            ...(action.tags ? { tags: action.tags } : {}),
          });
      return changed.map((card) => card.key);
    }
    if (action.kind === "clone") {
      const copies = new Map<string, Ticket>();
      const results = await operations.bulkClone(
        viewer,
        {
          tickets: rows.map((row) => ({ key: row.key, version: row.version })),
          children: action.children,
          links: action.links,
          requestId,
        },
        copies,
      );
      if (copies.size) {
        const originals = [...copies.keys()],
          clones = [...copies.values()].map((card) => card.id),
          before = await audience(db, tickets, originals),
          after = await audience(db, tickets, clones);
        for (const user of Object.keys(before))
          for (const [original, clone] of copies)
            if (before[user]![original] !== after[user]![clone.id])
              fail("Cloning would broaden or change the source audience; no rights are copied automatically");
      }
      return results.map((card) => card.key);
    }
    if (action.kind === "parents") {
      if (action.mode === "replace")
        await hierarchy.move(viewer, { keys: rows.map((row) => row.key), toParentKey: action.parentKey });
      else {
        if (!action.parentKey) throw new AppError(400, "validation_failed", "Choose a parent");
        for (const row of rows)
          if (action.mode === "add") await hierarchy.addParent(viewer, row.key, action.parentKey);
          else await hierarchy.removeParent(viewer, row.key, action.parentKey);
      }
      return rows.map((row) => row.key);
    }
    if (action.kind === "archive" || action.kind === "unarchive") {
      for (const row of rows)
        if (action.kind === "archive")
          await tickets.archive(viewer, row.key, { version: row.version, reason: action.reason });
        else await tickets.unarchive(viewer, row.key, row.version);
      return rows.map((row) => row.key);
    }
    if (action.kind === "trash" || action.kind === "restore") {
      if (!trash) throw new AppError(503, "internal_error", "Trash service is not ready");
      if (action.kind === "trash")
        return (
          await trash().trash(viewer, {
            keys: rows.map((row) => row.key),
            children: action.children,
            ...(action.targetKey ? { targetKey: action.targetKey } : {}),
            confirm: true,
          })
        ).deleted.map((item) => item.key);
      const restored = await trash().restore(viewer, { keys: rows.map((row) => row.key) });
      if (restored.skipped.length)
        fail("Restoration has unresolved relationships; no partial restoration is confirmed");
      return restored.restored.map((item) => item.key);
    }
    if (!action.preserveAllSourceContent) fail("Explicitly preserve source content and assignments before merging");
    const selected = new Set(rows.map((row) => row.key));
    const used = new Set<string>();
    const results = [];
    for (const [index, group] of action.groups.entries()) {
      const keys = [group.masterKey, ...group.duplicateKeys].map((key) => key.toUpperCase());
      if (keys.some((key) => !selected.has(key) || used.has(key)))
        fail("Merge groups must be explicit, disjoint and included in the reviewed selection");
      keys.forEach((key) => used.add(key));
      const cards: Ticket[] = [];
      for (const key of keys) cards.push(await tickets.get(viewer, key));
      const master = cards[0]!;
      if (cards.some((card) => card.typeId !== master.typeId))
        fail("Different types need an explicit field conversion plan; no values are discarded");
      const before = await audience(
        db,
        tickets,
        cards.map((card) => card.id),
      );
      for (const grants of Object.values(before)) {
        const expected = grants[master.id];
        if (cards.some((card) => grants[card.id] !== expected))
          fail("Duplicate groups have different permissions; no automatic grant mapping is allowed");
        if (JSON.parse(expected!).level === "full" && JSON.parse(expected!).masked.length)
          fail("A field mask prevents lossless merge content preservation");
      }
      for (const card of cards.slice(1)) {
        const acc = await tickets.access.evaluate(viewer, card.id);
        const denied = !acc.archiveAdmin || !acc.rights.has("status") || !acc.rights.has("edit");
        if (denied) throw new AppError(403, "forbidden", "Archiving duplicate sources requires archive administration");
        if (
          await db
            .prepare("SELECT ticket_id FROM ticket_rework WHERE feature_id=? OR ticket_id=? LIMIT 1")
            .get(card.id, card.id)
        )
          fail("Rework references require a separate explicit mapping before this merge");
      }
      const merged = await operations.merge(viewer, master.key, {
        version: master.version,
        duplicates: cards.slice(1).map((card) => ({ key: card.key, version: card.version })),
        requestId: `${requestId}:${index}`,
      });
      // Keep all conflicting source fields as attributable history, never plaintext past a field mask.
      for (const source of cards.slice(1)) {
        await tickets.history.record(merged.id, tickets.actorOf(viewer), [
          { field: "merge_source_snapshot", from: null, to: { raw: source, text: `Preserved source ${source.key}` } },
        ]);
        await db
          .prepare(
            "UPDATE ticket_source_links SET ticket_id=? WHERE ticket_id=? AND NOT EXISTS(SELECT 1 FROM ticket_source_links destination WHERE destination.ticket_id=? AND destination.provider=ticket_source_links.provider AND destination.url=ticket_source_links.url)",
          )
          .run(merged.id, source.id, merged.id);
      }
      const changed = await tickets.update(viewer, merged.key, {
        version: merged.version,
        description: [
          master.description,
          ...cards.slice(1).map((card) => `\n\n## ${card.key}\n${card.description}`),
        ].join(""),
        checklist: cards.flatMap((card) => card.checklist.map((item) => ({ ...item, id: randomUUID() }))),
        people: {
          assigneeIds: [...new Set(cards.flatMap((card) => card.people.assignees.map((person) => person.id)))],
          customerIds: [...new Set(cards.flatMap((card) => (card.people.customers ?? []).map((person) => person.id)))],
          reviewerIds: [...new Set(cards.flatMap((card) => (card.people.reviewers ?? []).map((person) => person.id)))],
          watcherIds: [...new Set(cards.flatMap((card) => card.people.watchers.map((person) => person.id)))],
        },
      });
      const after = await audience(db, tickets, [changed.id]);
      for (const user of Object.keys(before))
        if (before[user]![master.id] !== after[user]![changed.id])
          fail("Merge would change the audience or operation rights");
      results.push(changed.key);
    }
    if (used.size !== selected.size) fail("Every included ticket must belong to exactly one merge group");
    return results;
  }
  async function find(viewer: UserRow, id: string) {
    const row = (await db.prepare("SELECT * FROM consolidation_plans WHERE id=? AND actor_id=?").get(id, viewer.id)) as
      | Plan
      | undefined;
    if (!row) throw new AppError(404, "not_found", "Reviewed plan not found");
    return row;
  }
  function rememberAttempt(
    attempt: Attempt | undefined,
    command: ConsolidationCommand,
    selection: Selection,
    state: State,
  ) {
    if (!attempt) return;
    attempt.command = command;
    attempt.selection = selection;
    attempt.rows = state.tickets
      .filter((row) => selection.ids.includes(String(row.id)))
      .map((row) => ({ id: String(row.id), key: String(row.key), version: Number(row.version) }));
  }
  async function tracked<T extends object>(
    phase: ConsolidationPackageResult["phase"],
    viewer: UserRow,
    run: (attempt: Attempt) => Promise<T>,
  ) {
    const attempt: Attempt = {};
    const result = (
      outcome: ConsolidationPackageResult["outcome"],
      conflicts: ConsolidationPackageResult["conflicts"] = [],
    ): ConsolidationPackageResult =>
      atomicPackageResult({
        phase,
        outcome,
        keys: (attempt.rows ?? []).map((row) => row.key),
        excludedKeys: attempt.command?.selection.excludeKeys ?? [],
        conflicts,
      });
    try {
      const value = await run(attempt);
      return {
        ...value,
        ...(attempt.rows
          ? { packageResult: result(phase === "preview" ? "previewed" : phase === "confirm" ? "applied" : "undone") }
          : {}),
      };
    } catch (error) {
      if (!(error instanceof AppError) || !attempt.rows || !attempt.selection) throw error;
      const conflicts: ConsolidationPackageResult["conflicts"] = [];
      try {
        viewer = await currentActor(db, viewer);
        // Recheck after rollback. Never return retained keys after a grant/mask loss.
        await prove(viewer, attempt.selection.ids);
        for (const row of attempt.rows) {
          const current = await raw(viewer, row.id);
          if (current.row.version !== row.version)
            conflicts.push({ key: row.key, code: "version_conflict", fields: ["version"] });
        }
      } catch {
        throw error;
      }
      const fields = [...new Set((error.errors ?? []).map((issue) => issue.field))];
      const keys = new Set(attempt.rows.map((row) => row.key));
      const known = [
        ...new Set((error.errors ?? []).map((issue) => issue.message).filter((message) => keys.has(message))),
      ];
      if (known.length) for (const key of known) conflicts.push({ key, code: error.code, fields });
      else conflicts.push({ code: error.code, fields });
      throw new AppError(error.status, error.code, error.message, error.errors, {
        ...error.extensions,
        packageResult: result("rejected", conflicts),
      });
    }
  }
  const service = {
    async capabilities(viewer: UserRow, command: ConsolidationCommand) {
      viewer = await currentActor(db, viewer);
      const selection = await select(viewer, command);
      const access: Awaited<ReturnType<typeof tickets.access.evaluate>>[] = [];
      const items = [];
      const groups = new Map<
        string,
        { id: string; name: string; keys: string[]; statuses: { name: string; category: string; outcomes: string[] }[] }
      >();
      for (const id of selection.ids) {
        const item = await raw(viewer, id),
          row = item.row;
        access.push(item.acc);
        items.push({ key: row.key, title: row.title, spaceId: row.space_id, typeId: row.type_id });
        const groupId = JSON.stringify([row.space_id, row.type_id]);
        if (!groups.has(groupId)) {
          const scheme = await tickets.schemeFor(viewer, row);
          const name = (await db
            .prepare(
              "SELECT s.name AS space_name,t.name AS type_name FROM spaces s,ticket_types t WHERE s.id=? AND t.id=?",
            )
            .get(row.space_id, row.type_id)) as { space_name: string; type_name: string };
          groups.set(groupId, {
            id: groupId,
            name: `${name.space_name}: ${name.type_name}`,
            keys: [],
            statuses: scheme.statuses.map((status) => ({
              name: status.name,
              category: status.category,
              outcomes: [...status.outcomes],
            })),
          });
        }
        groups.get(groupId)!.keys.push(row.key);
      }
      const all = (right: string) => access.every((acc) => acc.rights.has(right as "edit"));
      return {
        count: selection.ids.length,
        selectionDigest: digest(selection.ids),
        maximum: SELECTION_LIMIT,
        items,
        statusGroups: [...groups.values()],
        editRights: { edit: all("edit"), status: all("status"), assign: all("assign"), dates: all("dates") },
        allowed: {
          transfer: all("move") && all("edit"),
          parents: all("move"),
          clone: all("edit"),
          edit: all("edit") || all("status") || all("assign") || all("dates"),
          merge: all("edit") && all("move") && all("status") && access.every((acc) => acc.archiveAdmin),
          archive: all("edit") && all("status") && access.every((acc) => acc.archiveAdmin),
          unarchive: all("edit") && all("status") && access.every((acc) => acc.archiveAdmin),
          trash: all("trash"),
          restore: all("restore"),
        },
      };
    },
    async mappings(viewer: UserRow, command: ConsolidationCommand) {
      viewer = await currentActor(db, viewer);
      const selection = await select(viewer, command);
      if (command.action.kind !== "transfer") return { items: [] };
      await tickets.requireCreate(viewer, command.action.targetSpaceId);
      const seen = new Set<string>(),
        items = [];
      for (const id of selection.ids) {
        const row = (await raw(viewer, id)).row;
        if (seen.has(row.status_id)) continue;
        seen.add(row.status_id);
        const source = (await db
          .prepare("SELECT name,category FROM scheme_statuses WHERE id=?")
          .get(row.status_id)) as { name: string; category: string };
        const scheme = await tickets.schemeFor(viewer, { ...row, space_id: command.action.targetSpaceId });
        items.push({
          sourceStatusId: row.status_id,
          sourceName: source.name,
          typeId: row.type_id,
          targets: scheme.statuses
            .filter((status) => status.category === source.category)
            .map((status) => ({ id: status.id, name: status.name })),
        });
      }
      return { items };
    },
    async preview(viewer: UserRow, command: ConsolidationCommand, attempt?: Attempt) {
      return db.transaction(async () => {
        await lockPackageTables(db);
        viewer = await currentActor(db, viewer);
        const selection = await select(viewer, command),
          ids = await graph(db, selection.ids);
        const originalAudience = await prove(viewer, ids);
        const before = await capture(db, ids),
          security = await securityDigest(db),
          rollback = {};
        rememberAttempt(attempt, command, selection, before);
        let resultKeys: string[] = [];
        let proposed: State | undefined;
        if (JSON.stringify(before).length > 10 * 1024 * 1024) fail("Review snapshot exceeds 10 MiB; split the package");
        try {
          await inAutomationContext(db, () =>
            notifier(db).enter([], () =>
              db.transaction(async () => {
                resultKeys = await perform(viewer, command, selection, randomUUID());
                proposed = await capture(db, ids);
                throw rollback;
              })(),
            ),
          );
        } catch (error) {
          if (error !== rollback) throw error;
        }
        const id = randomUUID();
        const stored = { command, selection, audienceDigest: digest(originalAudience) };
        await db
          .prepare(
            "INSERT INTO consolidation_plans(id,actor_id,state,command,ticket_ids,before_state,security_digest,created_at,expires_at) VALUES(?,?,'planned',?,?,?,?,?,?)",
          )
          .run(
            id,
            viewer.id,
            JSON.stringify(stored),
            JSON.stringify(ids),
            JSON.stringify(before),
            security,
            Date.now(),
            Date.now() + 3600000,
          );
        const changes = before.tickets
          .filter((row) => selection.ids.includes(String(row.id)))
          .map((original) => {
            const after = proposed?.tickets.find((row) => row.id === original.id);
            const fields = [];
            if (after)
              for (const field of [
                "space_id",
                "status_id",
                "outcome",
                "priority",
                "description",
                "checklist",
                "field_values",
                "tags",
                "start_date",
                "end_date",
                "archived_at",
                "deleted_at",
              ]) {
                if (JSON.stringify(original[field]) !== JSON.stringify(after[field]))
                  fields.push({
                    field,
                    before: String(original[field] ?? "—").slice(0, 2000),
                    after: String(after[field] ?? "—").slice(0, 2000),
                  });
              }
            const people = (state: State) =>
              state.ticket_people
                .filter((row) => row.ticket_id === original.id)
                .map((row) => `${row.role}:${row.user_id}`)
                .sort()
                .join(", ");
            if (proposed && people(before) !== people(proposed))
              fields.push({ field: "people", before: people(before), after: people(proposed) });
            return { key: String(original.key), fields };
          });
        return {
          id,
          changes,
          count: selection.ids.length,
          affected: ids.length,
          expiresAt: Date.now() + 3600000,
          items: before.tickets
            .filter((row) => selection.ids.includes(String(row.id)))
            .map((row) => ({
              key: row.key,
              version: row.version,
              spaceId: row.space_id,
              statusId: row.status_id,
              typeId: row.type_id,
              title: row.title,
            })),
          action: command.action.kind,
          proposedResults: command.action.kind === "clone" ? resultKeys.length : resultKeys,
          unknownExternalReferences: true,
          physicalDeletion: false,
        };
      })();
    },
    async cancel(viewer: UserRow, id: string) {
      viewer = await currentActor(db, viewer);
      const row = await find(viewer, id);
      if (row.state !== "planned") fail("Only an unapplied plan can be cancelled");
      await db
        .prepare("UPDATE consolidation_plans SET state='cancelled' WHERE id=? AND actor_id=? AND state='planned'")
        .run(id, viewer.id);
      return { cancelled: true };
    },
    async confirm(viewer: UserRow, id: string, attempt?: Attempt) {
      return db.transaction(async () => {
        await lockPackageTables(db);
        viewer = await currentActor(db, viewer);
        const row = await find(viewer, id);
        const reportStored = JSON.parse(row.command) as { command: ConsolidationCommand; selection: Selection };
        rememberAttempt(
          attempt,
          reportStored.command,
          reportStored.selection,
          JSON.parse(row.state === "applied" ? row.after_state! : row.before_state) as State,
        );
        if (row.state === "applied") {
          const result = JSON.parse(row.result!) as string[];
          for (const key of result) await raw(viewer, key);
          return { id, keys: result, undoAvailable: true };
        }
        if (row.state !== "planned" || row.expires_at < Date.now())
          fail("Plan expired or is no longer pending; preview again");
        const ids = JSON.parse(row.ticket_ids) as string[];
        await prove(viewer, ids);
        if (
          (await securityDigest(db)) !== row.security_digest ||
          digest(await capture(db, ids)) !== digest(JSON.parse(row.before_state))
        )
          fail("Data or permissions changed since preview; no changes were applied");
        const lock = await db
          .prepare("UPDATE consolidation_plans SET state='applied' WHERE id=? AND actor_id=? AND state='planned'")
          .run(id, viewer.id);
        if (!lock.changes) fail("Plan was already claimed");
        const stored = JSON.parse(row.command) as { command: ConsolidationCommand; selection: Selection };
        const events: NotifyEvent[] = [];
        const keys = await inAutomationContext(db, () =>
          notifier(db).batch(() =>
            notifier(db).enter(events, () => perform(viewer, stored.command, stored.selection, id)),
          ),
        );
        let afterIds = ids;
        if (stored.command.action.kind === "clone") {
          const created = (await db
            .prepare("SELECT result_keys FROM ticket_operations WHERE actor_id=? AND request_id=?")
            .get(viewer.id, id)) as { result_keys: string };
          const roots = JSON.parse(created.result_keys) as string[];
          for (const key of roots) afterIds.push(...(await tickets.tree.subtree([(await raw(viewer, key)).row.id])));
          afterIds = [...new Set(afterIds)].sort();
        }
        await db
          .prepare("UPDATE consolidation_plans SET ticket_ids=?,after_state=?,result=? WHERE id=?")
          .run(JSON.stringify(afterIds), JSON.stringify(await capture(db, afterIds)), JSON.stringify(keys), id);
        if (!events.length) {
          const recipients = (await db
            .prepare(
              `SELECT DISTINCT user_id FROM ticket_people WHERE ticket_id IN(SELECT value FROM ${jsonEach(db)}(?))`,
            )
            .all(JSON.stringify(stored.selection.ids))) as { user_id: string }[];
          await notifier(db).batch(() =>
            notifier(db).enter(events, () =>
              notifier(db).publish({
                kind: "package_changed",
                actorId: viewer.id,
                recipients: recipients.map((row) => row.user_id),
                batchId: id,
                entries: stored.selection.ids.map((ticketId) => ({ ticketId, excerpt: stored.command.action.kind })),
              }),
            ),
          );
        }
        await notifier(db).flush(events, { dispatch: false });
        const remaining =
          stored.command.action.kind === "transfer" && viewer.role === "superadmin"
            ? await Promise.all(
                [
                  ...new Set(
                    (JSON.parse(row.before_state) as State).tickets
                      .filter((ticket) => stored.selection.ids.includes(String(ticket.id)))
                      .map((ticket) => String(ticket.space_id)),
                  ),
                ].map((spaceId) => spaceDeletionInventory(db, spaceId)),
              )
            : undefined;
        return { id, keys, undoAvailable: true, ...(remaining ? { remaining } : {}) };
      })();
    },
    async undo(viewer: UserRow, id: string, attempt?: Attempt) {
      const notifications: NotifyEvent[] = [];
      return db.transaction(() =>
        notifier(db).batch(() =>
          notifier(db).enter(notifications, async () => {
            await lockPackageTables(db);
            viewer = await currentActor(db, viewer);
            const plan = await find(viewer, id);
            const reportStored = JSON.parse(plan.command) as { command: ConsolidationCommand; selection: Selection };
            rememberAttempt(
              attempt,
              reportStored.command,
              reportStored.selection,
              JSON.parse(plan.after_state ?? plan.before_state) as State,
            );
            if (plan.state === "undone") return { id, undone: true };
            if (plan.state !== "applied") fail("Only an applied package can be undone");
            const ids = JSON.parse(plan.ticket_ids) as string[];
            await prove(viewer, ids);
            if (
              (await securityDigest(db)) !== plan.security_digest ||
              digest(await capture(db, ids)) !== digest(JSON.parse(plan.after_state!))
            )
              fail(
                "Later changes or incoming references prevent safe undo; review the histories and recover explicitly",
              );
            const stored = JSON.parse(plan.command) as {
              command: ConsolidationCommand;
              selection: Selection;
              audienceDigest: string;
            };
            const before = JSON.parse(plan.before_state) as State,
              after = JSON.parse(plan.after_state!) as State;
            if (stored.command.action.kind === "clone") {
              const old = new Set(before.tickets.map((row) => row.id));
              for (const row of after.tickets)
                if (!old.has(row.id))
                  await tickets.archive(viewer, String(row.id), { version: Number(row.version), reason: "unmarked" });
            } else if (stored.command.action.kind !== "merge") {
              const action = stored.command.action;
              const selected = before.tickets.filter((row) => stored.selection.ids.includes(String(row.id)));
              if (action.kind === "trash" || action.kind === "restore") {
                if (!trash) throw new AppError(503, "internal_error", "Trash service is not ready");
                if (action.kind === "trash") {
                  const restored = await trash().restore(viewer, { keys: JSON.parse(plan.result!) as string[] });
                  if (restored.skipped.length) fail("Safe restore has unresolved relationships");
                } else
                  await trash().trash(viewer, {
                    keys: selected.map((row) => String(row.key)),
                    children: "keep",
                    confirm: true,
                  });
              } else
                for (const original of selected) {
                  const current = (await raw(viewer, String(original.id))).row;
                  if (action.kind === "transfer")
                    await transfer(viewer, [current], {
                      kind: "transfer",
                      targetSpaceId: String(original.space_id),
                      statusMap: { [current.status_id]: String(original.status_id) },
                      reason: `Undo reviewed package ${id}`,
                    });
                  else if (action.kind === "archive") await tickets.unarchive(viewer, current.id, current.version);
                  else if (action.kind === "unarchive")
                    await tickets.archive(viewer, current.id, {
                      version: current.version,
                      reason: (original.archive_reason ?? "unmarked") as "unmarked",
                    });
                  else if (action.kind === "parents") {
                    const parents = before.ticket_parents
                      .filter((row) => row.child_id === original.id)
                      .map((row) => String(row.parent_id));
                    const currentParents = await tickets.tree.parents(current.id);
                    for (const parent of currentParents)
                      if (!parents.includes(parent))
                        await hierarchy.removeParent(viewer, current.key, (await tickets.get(viewer, parent)).key);
                    for (const parent of parents)
                      if (!currentParents.includes(parent))
                        await hierarchy.addParent(viewer, current.key, (await tickets.get(viewer, parent)).key);
                  } else if (action.kind === "edit") {
                    const patch = action.patch;
                    let card = await tickets.get(viewer, current.id);
                    if (
                      (patch.status ||
                        action.statusTargets?.some((group) =>
                          group.keys.some((key) => key.toUpperCase() === current.key),
                        )) &&
                      card.statusId !== original.status_id
                    )
                      card = await tickets.transition(viewer, card.key, {
                        version: card.version,
                        statusId: String(original.status_id),
                        ...(original.outcome ? { outcome: String(original.outcome) } : {}),
                      });
                    const originalPeople = before.ticket_people.filter((row) => row.ticket_id === original.id);
                    const people = (role: string) =>
                      originalPeople.filter((row) => row.role === role).map((row) => String(row.user_id));
                    card = await tickets.update(viewer, card.key, {
                      version: card.version,
                      ...(patch.priority ? { priority: original.priority as Ticket["priority"] } : {}),
                      ...(patch.values ? { values: JSON.parse(String(original.field_values)) } : {}),
                      ...(action.dates?.startDate ? { startDate: original.start_date as string | null } : {}),
                      ...(action.dates?.endDate ? { endDate: original.end_date as string | null } : {}),
                      ...(action.tags ? { tags: JSON.parse(String(original.tags)) as string[] } : {}),
                      ...(patch.assigneeIds || patch.watcherIds
                        ? {
                            people: {
                              ...(patch.assigneeIds ? { assigneeIds: people("assignee") } : {}),
                              ...(patch.watcherIds ? { watcherIds: people("watcher") } : {}),
                            },
                          }
                        : {}),
                    });
                  }
                }
            } else {
              for (const ticket of before.tickets) {
                const acc = await tickets.access.evaluate(viewer, String(ticket.id));
                tickets.requireRight(acc, "bulk");
                tickets.requireRight(acc, "edit");
                tickets.requireRight(acc, "move");
                if (stored.command.action.kind === "merge" && !acc.archiveAdmin)
                  throw new AppError(403, "forbidden", "Unmerging requires archive administration");
              }
              await restore(db, before, after, viewer);
              for (const row of before.tickets)
                await tickets.history.record(String(row.id), tickets.actorOf(viewer), [
                  { field: "package_recovered", from: null, to: { raw: id, text: `Recovered reviewed package ${id}` } },
                ]);
              await tickets.tree.rebuild(ids);
              await tickets.numbering.renumber(
                { tickets: ids, spaces: [...new Set(before.tickets.map((row) => String(row.space_id)))] },
                { kind: "moved", key: String(before.tickets[0]!.key) },
              );
              await tickets.rollups.recompute(ids);
            }
            if (
              digest(
                await audience(
                  db,
                  tickets,
                  before.tickets.map((row) => String(row.id)),
                ),
              ) !== stored.audienceDigest
            )
              fail("Recovery would change original permissions; no changes were applied");
            await db.prepare("UPDATE consolidation_plans SET state='undone' WHERE id=?").run(id);
            await notifier(db).flush(notifications, { dispatch: false });
            return { id, undone: true };
          }),
        ),
      )();
    },
  };
  return {
    ...service,
    preview: (viewer: UserRow, command: ConsolidationCommand) =>
      tracked("preview", viewer, (attempt) => service.preview(viewer, command, attempt)),
    confirm: (viewer: UserRow, id: string) =>
      tracked("confirm", viewer, (attempt) => service.confirm(viewer, id, attempt)),
    undo: (viewer: UserRow, id: string) => tracked("undo", viewer, (attempt) => service.undo(viewer, id, attempt)),
  };
}
