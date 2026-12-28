import { mapSeries } from "../db/series.js";
import { isAbsenceType } from "./absence.js";
import { randomUUID } from "node:crypto";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import type { Ticket } from "@yourtask/contracts";
import { notifier } from "../notifications/service.js";
import { linkService } from "./links.js";
import type { TicketService } from "./service.js";

export interface CloneInput {
  version: number;
  requestId: string;
  children?: boolean;
  links?: boolean;
}

export interface BulkCloneInput {
  tickets: { key: string; version: number }[];
  requestId: string;
  children?: boolean;
  links?: boolean;
}

export interface MergeInput {
  version: number;
  requestId: string;
  duplicates: { key: string; version: number }[];
}

/** Clone uses canonical creation/update/link validation; the entire graph and retry record commit together. */
export function operationService(db: Database, tickets: TicketService) {
  const links = linkService(db, tickets);
  // Keep retry identity tied to the requested ticket, even after it redirects to a merge survivor.
  // Call only after loading the ticket with the viewer's current access rights.
  const requestKey = async (key: string) =>
    (
      (await db.prepare("SELECT key FROM tickets WHERE key = ? OR id = ?").get(key.toUpperCase(), key)) as {
        key: string;
      }
    ).key;
  const service = {
    async bulkClone(viewer: UserRow, input: BulkCloneInput, collector?: Map<string, Ticket>): Promise<Ticket[]> {
      return await db.transaction(async () => {
        const sources = await mapSeries(input.tickets, async (item) => ({
          ...(await tickets.load(viewer, item.key)),
          expected: item.version,
        }));
        for (const source of sources) tickets.requireRight(source.acc, "bulk");
        const fingerprint = JSON.stringify({
          operation: "bulkClone",
          ...input,
          tickets: await mapSeries(input.tickets, async (s) => ({ key: await requestKey(s.key), version: s.version })),
        });
        const previous = (await db
          .prepare("SELECT fingerprint, result_keys FROM ticket_operations WHERE actor_id = ? AND request_id = ?")
          .get(viewer.id, input.requestId)) as { fingerprint: string; result_keys: string | null } | undefined;
        if (previous) {
          if (previous.fingerprint !== fingerprint || !previous.result_keys)
            throw new AppError(409, "conflict", "Request id was already used with different bulk clone options");
          return await mapSeries(
            JSON.parse(previous.result_keys) as string[],
            async (key) => await tickets.get(viewer, key),
          );
        }
        if (!sources.length || sources.length > 200 || new Set(sources.map((s) => s.row.id)).size !== sources.length)
          throw new AppError(400, "validation_failed", "Choose 1–200 distinct tickets to clone");
        const selected = new Set(sources.map((s) => s.row.id));
        const graph = new Set<string>();
        for (const source of sources) {
          if (source.row.version !== source.expected)
            throw new AppError(409, "version_conflict", `${source.row.key} changed; refresh and retry`);
          const descendants = input.children ? await tickets.tree.subtree([source.row.id]) : [source.row.id];
          if (descendants.some((id) => id !== source.row.id && selected.has(id)))
            throw new AppError(
              400,
              "validation_failed",
              "Select each descendant only through its selected root when copying children",
            );
          descendants.forEach((id) => graph.add(id));
        }
        if (graph.size > 200) throw new AppError(400, "validation_failed", "Bulk clone graph exceeds 200 tickets");
        const sharedCopies = collector ?? new Map<string, Ticket>();
        const results = await mapSeries(
          sources,
          async (source) =>
            await service.clone(
              viewer,
              source.row.key,
              {
                version: source.expected,
                requestId: randomUUID(),
                children: input.children ?? false,
                links: input.links ?? false,
              },
              sharedCopies,
            ),
        );
        await db
          .prepare(
            "INSERT INTO ticket_operations (actor_id,request_id,fingerprint,result_key,result_keys) VALUES (?,?,?,?,?)",
          )
          .run(
            viewer.id,
            input.requestId,
            fingerprint,
            results[0]!.key,
            JSON.stringify(results.map((ticket) => ticket.key)),
          );
        return results;
      })();
    },
    async merge(viewer: UserRow, key: string, input: MergeInput): Promise<Ticket> {
      return await db.transaction(async () => {
        const master = await tickets.load(viewer, key);
        const fingerprint = JSON.stringify({ operation: "merge", key: await requestKey(key), ...input });
        const previous = (await db
          .prepare("SELECT fingerprint, result_key FROM ticket_operations WHERE actor_id = ? AND request_id = ?")
          .get(viewer.id, input.requestId)) as { fingerprint: string; result_key: string } | undefined;
        // Replays still require access and merge rights on the surviving ticket.
        tickets.requireRight(master.acc, "edit");
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw new AppError(409, "conflict", "Request id was already used with different merge options");
          return await tickets.get(viewer, previous.result_key);
        }
        const sources = await mapSeries(input.duplicates, async (item) => ({
          ...(await tickets.load(viewer, item.key)),
          expected: item.version,
        }));
        const ids = sources.map((item) => item.row.id);
        if (!ids.length || ids.length > 200 || new Set([master.row.id, ...ids]).size !== ids.length + 1)
          throw new AppError(
            400,
            "validation_failed",
            "Choose distinct duplicate tickets other than the master (maximum 200)",
          );
        for (const item of [master, ...sources]) {
          tickets.requireRight(item.acc, "edit");
          tickets.requireRight(item.acc, "status");
          tickets.requireRight(item.acc, "move");
          if (sources.some((source) => source.row.id === item.row.id) && !item.acc.archiveAdmin)
            throw new AppError(403, "forbidden", "Archiving duplicate sources requires archive administration");
          if (sources.length > 1) tickets.requireRight(item.acc, "bulk");
          if (isAbsenceType(item.row.type_id))
            throw new AppError(400, "validation_failed", "Absences cannot be merged");
          if ((await tickets.get(viewer, item.row.id)).masked.length)
            throw new AppError(403, "forbidden", "Cannot merge a ticket with hidden fields");
          if (item.row.archived_at !== null)
            throw new AppError(409, "conflict", "Return tickets from the archive before merging");
          const expected = "expected" in item ? item.expected : input.version;
          if (item.row.version !== expected)
            throw new AppError(409, "version_conflict", `${item.row.key} changed; refresh and retry`);
          if (item.row.is_test !== master.row.is_test)
            throw new AppError(400, "validation_failed", "Test and production tickets cannot be merged");
        }
        await tickets.lockVersions(viewer, [master.row, ...sources.map((source) => source.row)]);
        // Reject ancestor merges instead of silently dropping structural edges or creating a cycle.
        for (const source of sources) {
          if (
            (await tickets.tree.isAncestorOrSelf(source.row.id, master.row.id)) ||
            (await tickets.tree.isAncestorOrSelf(master.row.id, source.row.id))
          )
            throw new AppError(
              422,
              "hierarchy_cycle",
              "Master and duplicate cannot be ancestors of each other; move them first",
            );
        }
        const terminalStatus = new Map<string, string>();
        for (const source of sources) {
          const done = (await db
            .prepare(
              "SELECT s.id FROM scheme_statuses s JOIN status_schemes scheme ON scheme.id = s.scheme_id WHERE scheme.type_id = ? AND s.category = 'done' ORDER BY s.position LIMIT 1",
            )
            .get(source.row.type_id)) as { id: string } | undefined;
          if (!done)
            throw new AppError(
              400,
              "validation_failed",
              `${source.row.key} has no completed status; configure its workflow before merging`,
            );
          terminalStatus.set(source.row.id, done.id);
        }
        const settings = (await db
          .prepare("SELECT max_ticket_bytes, max_space_bytes FROM attachment_settings WHERE id = 1")
          .get()) as { max_ticket_bytes: number; max_space_bytes: number };
        const sourceIds = [master.row.id, ...ids];
        const attachmentRows = (await db
          .prepare(
            `SELECT ticket_id, coalesce(sum(size),0) AS bytes FROM attachments
          WHERE ticket_id IN (${sourceIds.map(() => "?").join(",")}) GROUP BY ticket_id`,
          )
          .all(...sourceIds)) as { ticket_id: string; bytes: string | number }[];
        const bytes = new Map(attachmentRows.map((row) => [row.ticket_id, Number(row.bytes)]));
        const ticketBytes = (id: string) => bytes.get(id) ?? 0;
        if (sourceIds.reduce((sum, id) => sum + ticketBytes(id), 0) > settings.max_ticket_bytes)
          throw new AppError(400, "validation_failed", "Merged attachments exceed the ticket storage limit");
        const spaceBytes = (
          (await db
            .prepare(
              "SELECT coalesce(sum(a.size), 0) AS n FROM attachments a JOIN tickets t ON t.id = a.ticket_id WHERE t.space_id = ?",
            )
            .get(master.row.space_id)) as { n: number }
        ).n;
        if (
          Number(spaceBytes) +
            sources
              .filter((s) => s.row.space_id !== master.row.space_id)
              .reduce((sum, s) => sum + ticketBytes(s.row.id), 0) >
          settings.max_space_bytes
        )
          throw new AppError(400, "validation_failed", "Merged attachments exceed the destination space storage limit");
        const affected = new Set<string>([master.row.id]);
        const now = Date.now();
        for (const source of sources) {
          const old = source.row;
          for (const childId of await tickets.tree.children(old.id)) {
            const child = await tickets.load(viewer, childId);
            tickets.requireRight(child.acc, "move");
            await tickets.checkLink(master.row, child.row);
            await tickets.detach(viewer, [{ parent: old, child: child.row }], `Merged into ${master.row.key}`);
            if (!(await tickets.tree.parents(childId)).includes(master.row.id))
              await tickets.attach(viewer, master.row, child.row, undefined, `Merged from ${old.key}`);
            affected.add(childId);
            await db
              .prepare("UPDATE tickets SET version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?")
              .run(viewer.id, now, childId);
          }
          for (const parentId of await tickets.tree.parents(old.id)) {
            const parent = await tickets.load(viewer, parentId);
            await tickets.detach(viewer, [{ parent: parent.row, child: old }], `Merged into ${master.row.key}`);
            affected.add(parentId);
          }
          for (const table of ["ticket_comments", "attachments", "attachment_uploads", "ticket_web_links"])
            await db.prepare(`UPDATE ${table} SET ticket_id = ? WHERE ticket_id = ?`).run(master.row.id, old.id);
          await db
            .prepare(
              `INSERT INTO ticket_people (ticket_id, user_id, role, position) SELECT ?, user_id, role, position FROM ticket_people WHERE ticket_id = ? AND role = 'watcher' ON CONFLICT DO NOTHING`,
            )
            .run(master.row.id, old.id);
          await db.prepare("DELETE FROM ticket_people WHERE ticket_id = ? AND role = 'watcher'").run(old.id);
          const relations = (await db
            .prepare(
              "SELECT l.*, lt.symmetric FROM ticket_links l JOIN link_types lt ON lt.id = l.type_id WHERE from_id = ? OR to_id = ?",
            )
            .all(old.id, old.id)) as {
            id: string;
            type_id: string;
            from_id: string;
            to_id: string;
            symmetric: number;
            created_by: string | null;
            created_at: number;
          }[];
          for (const relation of relations) {
            let from = relation.from_id === old.id ? master.row.id : relation.from_id;
            let to = relation.to_id === old.id ? master.row.id : relation.to_id;
            await db.prepare("DELETE FROM ticket_links WHERE id = ?").run(relation.id);
            if (from === to) continue;
            if (relation.symmetric && from > to) [from, to] = [to, from];
            await db
              .prepare(
                `INSERT INTO ticket_links (id, type_id, from_id, to_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
              )
              .run(relation.id, relation.type_id, from, to, relation.created_by, relation.created_at);
          }
          await db
            .prepare(
              `INSERT INTO ticket_links (id, type_id, from_id, to_id, created_by, created_at) VALUES (?, 'link-duplicates', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
            )
            .run(randomUUID(), old.id, master.row.id, viewer.id, now);
          await db
            .prepare(
              "UPDATE tickets SET outcome = 'duplicate', status_changed_at = CASE WHEN status_id <> ? THEN ? ELSE status_changed_at END, status_id = ?, archived_at = ?, archive_reason = 'done', version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?",
            )
            .run(terminalStatus.get(old.id), now, terminalStatus.get(old.id), now, viewer.id, now, old.id);
          // Flatten previous redirects so every historical key resolves in one lookup.
          await db.prepare("UPDATE ticket_redirects SET target_id = ? WHERE target_id = ?").run(master.row.id, old.id);
          await db
            .prepare("INSERT INTO ticket_redirects (source_id, target_id, created_by, created_at) VALUES (?, ?, ?, ?)")
            .run(old.id, master.row.id, viewer.id, now);
          await tickets.history.record(old.id, tickets.actorOf(viewer), [
            {
              field: "status",
              from: await tickets.history.statusValue(old.status_id),
              to: await tickets.history.statusValue(terminalStatus.get(old.id)!),
            },
            {
              field: "outcome",
              from: old.outcome ? { raw: old.outcome, text: old.outcome } : null,
              to: { raw: "duplicate", text: "duplicate" },
            },
            { field: "mergedInto", from: null, to: tickets.linkText(master.row) },
          ]);
          await tickets.history.record(master.row.id, tickets.actorOf(viewer), [
            { field: "mergedFrom", from: null, to: tickets.linkText(old) },
          ]);
        }
        await db
          .prepare("UPDATE tickets SET version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?")
          .run(viewer.id, now, master.row.id);
        await tickets.numbering.renumber(
          {
            tickets: [...affected],
            parents: [...affected],
            spaces: [...new Set([master.row.space_id, ...sources.map((s) => s.row.space_id)])],
          },
          { kind: "removed", key: master.row.key },
        );
        await tickets.rollups.recompute([...affected]);
        const recipients = (
          (await db
            .prepare("SELECT user_id FROM ticket_people WHERE ticket_id = ? AND role = 'watcher'")
            .all(master.row.id)) as { user_id: string }[]
        ).map((p) => p.user_id);
        await notifier(db).publish({
          kind: "status_changed",
          actorId: viewer.id,
          recipients,
          batchId: input.requestId,
          entries: [
            {
              ticketId: master.row.id,
              from: sources.map((s) => s.row.key).join(", "),
              to: `Merged into ${master.row.key}`,
            },
          ],
        });
        await db
          .prepare("INSERT INTO ticket_operations (actor_id, request_id, fingerprint, result_key) VALUES (?, ?, ?, ?)")
          .run(viewer.id, input.requestId, fingerprint, master.row.key);
        return await tickets.get(viewer, master.row.id);
      })();
    },
    async clone(viewer: UserRow, key: string, input: CloneInput, sharedCopies?: Map<string, Ticket>): Promise<Ticket> {
      return await db.transaction(async () => {
        const source = await tickets.get(viewer, key);
        const fingerprint = JSON.stringify({ key: await requestKey(key), ...input });
        const previous = (await db
          .prepare("SELECT fingerprint, result_key FROM ticket_operations WHERE actor_id = ? AND request_id = ?")
          .get(viewer.id, input.requestId)) as { fingerprint: string; result_key: string } | undefined;
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw new AppError(409, "conflict", "Request id was already used with different clone options");
          return await tickets.get(viewer, previous.result_key);
        }
        if (source.version !== input.version)
          throw new AppError(409, "version_conflict", "Source ticket changed", undefined, { current: source });
        await tickets.lockVersions(viewer, [source]);
        const ids = input.children ? await tickets.tree.topo(await tickets.tree.subtree([source.id])) : [source.id];
        if (ids.length > 200) throw new AppError(400, "validation_failed", "Clone selection exceeds 200 tickets");
        const originals = new Map(await mapSeries(ids, async (id) => [id, await tickets.get(viewer, id)]));
        for (const original of originals.values()) {
          if (isAbsenceType(original.typeId)) throw new AppError(400, "validation_failed", "Absences cannot be cloned");
          if (original.masked.length) throw new AppError(403, "forbidden", "Cannot clone a ticket with hidden fields");
          if (ids.length > 1) tickets.requireRight((await tickets.load(viewer, original.id)).acc, "bulk");
        }
        const copies = sharedCopies ?? new Map<string, Ticket>();
        for (const original of originals.values()) {
          if (copies.has(original.id)) continue;
          const created = await tickets.create(
            viewer,
            {
              spaceId: original.spaceId,
              typeId: original.typeId,
              title: original.title,
              description: original.description,
            },
            { clonedFrom: original },
          );
          const copy = await tickets.update(viewer, created.id, {
            version: created.version,
            description: original.description,
            checklist: original.checklist.map((item) => ({ ...item, done: false, id: randomUUID(), childKey: null })),
            values: original.values,
            priority: original.priority,
            tags: original.tags,
            startDate: original.startDate,
            endDate: original.endDate,
            people: {
              assigneeIds: original.people.assignees.map((p) => p.id),
              watcherIds: original.people.watchers.map((p) => p.id),
              customerIds: (
                original.people.customers ?? (original.people.customer ? [original.people.customer] : [])
              ).map((person) => person.id),
              reviewerIds: (original.people.reviewers ?? (original.people.tester ? [original.people.tester] : [])).map(
                (person) => person.id,
              ),
            },
          });
          copies.set(original.id, copy);
          await links.add(viewer, copy.key, { typeId: "link-clones", targetKey: original.key, direction: "out" });
        }
        for (const original of originals.values()) {
          const copy = copies.get(original.id)!;
          for (const parentId of await tickets.tree.parents(original.id)) {
            const parent = copies.get(parentId);
            if (parent) await tickets.attach(viewer, await tickets.byId(parent.id), await tickets.byId(copy.id));
          }
          const checklist = original.checklist
            .map((item) => ({
              ...item,
              done: false,
              id: randomUUID(),
              childKey: item.childKey ? [...originals.values()].find((o) => o.key === item.childKey)?.id : null,
            }))
            .map((item) => ({ ...item, childKey: item.childKey ? (copies.get(item.childKey)?.key ?? null) : null }));
          await tickets.update(viewer, copy.id, { version: (await tickets.get(viewer, copy.id)).version, checklist });
          if (input.links) {
            for (const relation of (await db
              .prepare("SELECT type_id, from_id, to_id FROM ticket_links WHERE from_id = ? OR to_id = ?")
              .all(original.id, original.id)) as { type_id: string; from_id: string; to_id: string }[]) {
              if (relation.type_id === "link-clones") continue;
              const targetId = relation.from_id === original.id ? relation.to_id : relation.from_id;
              const target = copies.get(targetId) ?? (await tickets.get(viewer, targetId));
              const direction = relation.from_id === original.id ? "out" : "in";
              const exists = await db
                .prepare("SELECT 1 FROM ticket_links WHERE type_id = ? AND from_id = ? AND to_id = ?")
                .get(
                  relation.type_id,
                  direction === "out" ? copy.id : target.id,
                  direction === "out" ? target.id : copy.id,
                );
              if (!exists && target.id !== copy.id)
                await links.add(viewer, copy.key, { typeId: relation.type_id, targetKey: target.key, direction });
            }
          }
        }
        await tickets.numbering.renumber(
          {
            tickets: [...copies.values()].map((t) => t.id),
            parents: [...copies.values()].map((t) => t.id),
            spaces: [...new Set([...copies.values()].map((t) => t.spaceId))],
          },
          { kind: "inserted", key: source.key },
        );
        await tickets.rollups.recompute([...copies.values()].map((t) => t.id));
        const result = await tickets.get(viewer, copies.get(source.id)!.id);
        await db
          .prepare("INSERT INTO ticket_operations (actor_id, request_id, fingerprint, result_key) VALUES (?, ?, ?, ?)")
          .run(viewer.id, input.requestId, fingerprint, result.key);
        return result;
      })();
    },
  };
  return service;
}
