import { jsonExtract } from "../db/product-sql.js";
import type { HistoryValue } from "@yourtask/contracts";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "../db/index.js";
import { historyService } from "../tickets/history.js";
import { numberingService } from "../tickets/numbering.js";
import { treeStore } from "../tickets/tree.js";
import type { ImportKind, ReportImport, TaigaImport, TaigaTicket } from "./model.js";

export interface TaigaWriterOptions {
  keyPrefix?: string;
  /** Explicit catalog matches only; email/name similarities never grant an account identity. */
  peopleMap?: Record<string, string>;
}
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Non-destructive importer. The immediate transaction serializes identity checks and key allocation. */
export function writeTaiga(db: Database, input: TaigaImport, report: ReportImport, options: TaigaWriterOptions = {}) {
  const keyPrefix = options.keyPrefix ?? "AOS";
  if (!/^[A-Z][A-Z0-9_]*$/.test(keyPrefix)) throw new Error("Invalid ticket key prefix");
  const entries: Parameters<ReportImport>[0][] = [];
  const emit: ReportImport = (entry) => entries.push(entry);
  const result = db
    .transaction(() => {
      const now = Date.now();
      const lookup = db.prepare(
        "SELECT target_id, fingerprint, target_version FROM import_records WHERE kind = ? AND source_key = ?",
      );
      const remember = db.prepare(
        "INSERT INTO import_records (kind, source_key, target_id, fingerprint, imported_at, target_version) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const existing = (kind: ImportKind, key: string, value: unknown) => {
        const row = lookup.get(kind, key) as { target_id: string; fingerprint: string } | undefined;
        if (row)
          emit({
            kind,
            sourceKey: key,
            state: row.fingerprint === fingerprint(value) ? "unchanged" : "loss",
            targetId: row.target_id,
            ...(row.fingerprint === fingerprint(value)
              ? {}
              : { message: "Source changed after first import; local data retained" }),
          });
        return row?.target_id;
      };
      const save = (kind: ImportKind, key: string, target: string, value: unknown) => {
        remember.run(kind, key, target, fingerprint(value), now, kind === "ticket" ? 1 : null);
        emit({ kind, sourceKey: key, state: "created", targetId: target });
      };
      const loss = (kind: ImportKind, sourceKey: string, message: string) =>
        emit({ kind, sourceKey, state: "loss", message });
      const people = new Map<string, string>();
      for (const person of input.people) {
        let id = existing("person", person.sourceKey, person);
        if (!id) {
          id = options.peopleMap?.[person.sourceKey];
          if (id && !db.prepare("SELECT 1 FROM users WHERE id = ? AND is_test = 0").get(id))
            throw new Error(`Unknown catalog match: ${person.sourceKey}`);
          if (!id) {
            id = randomUUID();
            db.prepare(
              `INSERT INTO users (id, name, email, role, locale, is_test, deactivated_at, catalog_match, created_at, updated_at)
            VALUES (?, ?, ?, 'member', 'ru', 0, ?, 'unresolved', ?, ?)`,
            ).run(id, person.name, person.email ?? null, now, now, now);
            loss(
              "person",
              person.sourceKey,
              "Created inactive historical person; catalog account mapping requires review",
            );
          }
          save("person", person.sourceKey, id, person);
        }
        if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(id))
          throw new Error(`Imported person target missing: ${person.sourceKey}`);
        people.set(person.sourceKey, id);
      }
      const personId = (key: string | undefined, owner: string) => {
        if (!key) return null;
        const id = people.get(key);
        if (!id) loss("ticket", owner, `Unmapped person: ${key}`);
        return id ?? null;
      };
      const history = historyService(db);
      const tree = treeStore(db);
      const numbering = numberingService(db, tree, history);
      const targets = new Map<string, string>();
      const inserted = new Set<string>();
      const spaces = new Set<string>();
      const ticketBySource = new Map(input.tickets.map((ticket) => [ticket.sourceKey, ticket]));
      const statusFor = (ticket: TaigaTicket, name: string) =>
        db
          .prepare(
            `SELECT s.id, s.name, s.category, s.outcomes FROM scheme_statuses s
      JOIN status_schemes sc ON sc.id = s.scheme_id JOIN ticket_types t ON t.id = sc.type_id
      JOIN spaces sp ON sp.slug = ? WHERE t.key = ? AND sc.id =
      (SELECT id FROM status_schemes WHERE type_id = t.id AND (space_id = sp.id OR space_id IS NULL) ORDER BY space_id IS NULL LIMIT 1)
      AND lower(s.name) = lower(?)`,
          )
          .get(ticket.spaceSlug, ticket.typeKey, name) as
          | { id: string; name: string; category: string; outcomes: string }
          | undefined;
      // Partial source histories can end before the effective current status. Such an event
      // cannot date the current status; retain an unchanged local period or use source updatedAt.
      function importedStatusTime(ticket: TaigaTicket, statusId: string, fallback: number) {
        const latest = ticket.history
          .filter((event) => event.field === "status")
          .sort((a, b) => a.at - b.at || a.sourceKey.localeCompare(b.sourceKey))
          .at(-1);
        if (!latest) return fallback;
        const name =
          latest.toText ??
          (typeof latest.to === "string"
            ? latest.to
            : latest.to && typeof latest.to === "object" && "name" in latest.to
              ? String(latest.to.name)
              : "");
        return statusFor(ticket, name)?.id === statusId ? latest.at : fallback;
      }
      function reconcileChildren(ticket: TaigaTicket, id: string) {
        const events = [...ticket.history].sort((a, b) => a.at - b.at || a.sourceKey.localeCompare(b.sourceKey));
        const statusName = (value: unknown, text?: string) =>
          text ??
          (typeof value === "string"
            ? value
            : value && typeof value === "object" && "name" in value
              ? String(value.name)
              : "");
        const actor = (key?: string) => {
          const user = personId(key, ticket.sourceKey);
          const name = user
            ? (db.prepare("SELECT name FROM users WHERE id = ?").get(user) as { name: string }).name
            : null;
          return { id: user, name, source: "system" as const, detail: `import:taiga` };
        };
        for (const event of events) {
          if (existing("history", event.sourceKey, event)) continue;
          let from: HistoryValue | null =
            event.from === null ? null : { raw: event.from, text: event.fromText ?? String(event.from) };
          let to: HistoryValue | null =
            event.to === null ? null : { raw: event.to, text: event.toText ?? String(event.to) };
          if (event.field === "status") {
            const before = statusFor(ticket, statusName(event.from, event.fromText));
            const after = statusFor(ticket, statusName(event.to, event.toText));
            if (!after || (event.from !== null && !before)) {
              loss("history", event.sourceKey, "Historical status has no workflow mapping; event skipped");
              db.prepare("UPDATE tickets SET history_incomplete = 1 WHERE id = ?").run(id);
              continue;
            }
            from = before ? history.statusValue(before.id) : null;
            to = history.statusValue(after.id);
          }
          history.record(id, actor(event.actorKey), [{ field: event.field, from, to }], event.at);
          save("history", event.sourceKey, id, event);
        }
        if (ticket.historyIncomplete)
          loss("history", ticket.sourceKey, "Source history unavailable or incomplete; current status is a snapshot");
        for (const comment of ticket.comments) {
          if (existing("comment", comment.sourceKey, comment)) continue;
          const commentId = randomUUID();
          const user = personId(comment.authorKey, ticket.sourceKey);
          const name = user
            ? (db.prepare("SELECT name FROM users WHERE id = ?").get(user) as { name: string }).name
            : "Unknown Taiga author";
          db.prepare(
            "INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, body, created_at, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run(commentId, id, user, name, comment.body, comment.createdAt, comment.editedAt ?? null);
          save("comment", comment.sourceKey, commentId, comment);
        }
      }
      for (const ticket of input.tickets) {
        const imported = lookup.get("ticket", ticket.sourceKey) as
          | { target_id: string; fingerprint: string; target_version: number | null }
          | undefined;
        const old = imported?.target_id;
        if (old) {
          const local = db.prepare("SELECT version, deleted_at, purged_at FROM tickets WHERE id = ?").get(old) as
            | { version: number; deleted_at: number | null; purged_at: number | null }
            | undefined;
          if (!local) throw new Error(`Imported ticket target missing: ${ticket.sourceKey}`);
          targets.set(ticket.sourceKey, old);
          for (const sourceKey of ticket.restrictedCommentKeys ?? []) {
            const record = lookup.get("comment", sourceKey) as { target_id: string } | undefined;
            if (!record) continue;
            const hidden = db
              .prepare(
                "UPDATE ticket_comments SET body = '', deleted_at = ? WHERE id = ? AND ticket_id = ? AND deleted_at IS NULL",
              )
              .run(now, record.target_id, old);
            if (hidden.changes) {
              db.prepare("DELETE FROM comment_mentions WHERE comment_id = ?").run(record.target_id);
              emit({
                kind: "comment",
                sourceKey,
                state: "updated",
                targetId: record.target_id,
                message: "Previously imported comment restricted by source",
              });
            }
          }
          if (imported.fingerprint === fingerprint(ticket)) {
            if (local.deleted_at !== null || local.purged_at !== null) {
              loss("ticket", ticket.sourceKey, "Local ticket was removed; source was not restored");
              targets.delete(ticket.sourceKey);
              continue;
            }
            emit({ kind: "ticket", sourceKey: ticket.sourceKey, state: "unchanged", targetId: old });
            for (const comment of ticket.comments) {
              const record = lookup.get("comment", comment.sourceKey) as { target_id: string } | undefined;
              const present =
                record &&
                db.prepare("SELECT 1 FROM ticket_comments WHERE id = ? AND deleted_at IS NULL").get(record.target_id);
              if (present)
                emit({ kind: "comment", sourceKey: comment.sourceKey, state: "unchanged", targetId: record.target_id });
              else loss("comment", comment.sourceKey, "Imported comment is unavailable; source was not restored");
            }
            continue;
          }
          if (local.version !== imported.target_version || local.deleted_at || local.purged_at) {
            loss("ticket", ticket.sourceKey, "Local ticket changed after import; source update requires review");
            continue;
          }
        }
        const space = db.prepare("SELECT id, is_test FROM spaces WHERE slug = ?").get(ticket.spaceSlug) as
          | { id: string; is_test: number }
          | undefined;
        const type = db.prepare("SELECT id FROM ticket_types WHERE key = ? AND is_test = 0").get(ticket.typeKey) as
          | { id: string }
          | undefined;
        const status = statusFor(ticket, ticket.statusName);
        if (!space || space.is_test || !type || !status) {
          loss(
            "ticket",
            ticket.sourceKey,
            "Missing production space, type, or effective workflow status; ticket skipped",
          );
          continue;
        }
        const outcomes = JSON.parse(status.outcomes) as string[];
        let outcome = ticket.outcome ?? null;
        if (status.category === "done") {
          if (!outcome || !outcomes.includes(outcome)) {
            outcome = outcomes[0] ?? null;
            loss("ticket", ticket.sourceKey, `Completion outcome mapped to ${outcome ?? "none"}`);
          }
        } else if (outcome) {
          outcome = null;
          loss("ticket", ticket.sourceKey, "Outcome omitted for unfinished status");
        }
        const priority = ["highest", "high", "normal", "low", "lowest"].includes(ticket.priority ?? "")
          ? ticket.priority
          : "normal";
        if (ticket.priority && priority !== ticket.priority)
          loss("ticket", ticket.sourceKey, `Priority mapped to normal: ${ticket.priority}`);
        if (old) {
          const before = db
            .prepare(
              "SELECT space_id, type_id, title, description, priority, tags, start_date, end_date, status_id, status_changed_at FROM tickets WHERE id = ?",
            )
            .get(old) as {
            space_id: string;
            type_id: string;
            title: string;
            description: string;
            priority: string;
            tags: string;
            start_date: string | null;
            end_date: string | null;
            status_id: string;
            status_changed_at: number;
          };
          if (
            (before.space_id !== space.id || before.type_id !== type.id) &&
            db.prepare("SELECT 1 FROM ticket_parents WHERE parent_id = ? OR child_id = ?").get(old, old)
          ) {
            loss("ticket", ticket.sourceKey, "Source type/space change affects an existing hierarchy; review required");
            continue;
          }
          const roadmap = db
            .prepare(
              `SELECT max(CASE WHEN ${jsonExtract(db)}(metadata, '$.startDate') IS NOT NULL THEN 1 ELSE 0 END) AS "ownsStart",
                    max(CASE WHEN ${jsonExtract(db)}(metadata, '$.endDate') IS NOT NULL THEN 1 ELSE 0 END) AS "ownsEnd"
              FROM import_records WHERE kind = 'roadmap' AND target_id = ?`,
            )
            .get(old) as { ownsStart: number | null; ownsEnd: number | null };
          const startDate = roadmap.ownsStart ? before.start_date : (ticket.startDate ?? null);
          const endDate = roadmap.ownsEnd ? before.end_date : (ticket.endDate ?? null);
          spaces.add(before.space_id);
          const changes = (
            [
              ["title", before.title, ticket.title],
              ["description", before.description, ticket.description],
              ["priority", before.priority, priority],
              ["tags", JSON.parse(before.tags), ticket.tags],
              ["startDate", before.start_date, startDate],
              ["endDate", before.end_date, endDate],
            ] as const
          )
            .filter(([, from, to]) => JSON.stringify(from) !== JSON.stringify(to))
            .map(([field, from, to]) => ({
              field,
              from: from === null ? null : { raw: from, text: String(from) },
              to: to === null ? null : { raw: to, text: String(to) },
            }));
          history.record(
            old,
            { id: null, name: null, source: "system", detail: "import:taiga:update" },
            changes,
            ticket.updatedAt,
          );
          const author = personId(ticket.createdByKey, ticket.sourceKey);
          const archive = ticket.archiveReason ?? null;
          db.prepare(
            `UPDATE tickets SET space_id = ?, type_id = ?, status_id = ?, outcome = ?, title = ?, description = ?, priority = ?, tags = ?,
          start_date = ?, end_date = ?, archived_at = ?, archive_reason = ?, updated_by = ?, updated_at = ?, status_changed_at = ?,
          legacy_number = ?, history_incomplete = ?, version = version + 1 WHERE id = ?`,
          ).run(
            space.id,
            type.id,
            status.id,
            outcome,
            ticket.title,
            ticket.description,
            priority,
            JSON.stringify(ticket.tags),
            startDate,
            endDate,
            archive ? ticket.updatedAt : null,
            archive,
            author,
            ticket.updatedAt,
            importedStatusTime(
              ticket,
              status.id,
              before.status_id === status.id ? before.status_changed_at : ticket.updatedAt,
            ),
            ticket.legacyNumber,
            ticket.historyIncomplete ? 1 : 0,
            old,
          );
          db.prepare("DELETE FROM ticket_people WHERE ticket_id = ?").run(old);
          for (const [role, keys] of [
            ["assignee", ticket.assigneeKeys],
            ["watcher", ticket.watcherKeys],
          ] as const)
            keys.forEach((key, position) => {
              const user = personId(key, ticket.sourceKey);
              if (user)
                db.prepare(
                  `INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
                ).run(old, user, role, position);
            });
          db.prepare(
            "UPDATE import_records SET fingerprint = ?, target_version = (SELECT version FROM tickets WHERE id = ?), imported_at = ? WHERE kind = 'ticket' AND source_key = ?",
          ).run(fingerprint(ticket), old, now, ticket.sourceKey);
          db.prepare(
            `UPDATE import_records SET target_version = (SELECT version FROM tickets WHERE id = ?)
              WHERE kind = 'roadmap' AND target_id = ? AND target_version = ?`,
          ).run(old, old, imported.target_version);
          emit({ kind: "ticket", sourceKey: ticket.sourceKey, state: "updated", targetId: old });
          spaces.add(space.id);
          for (const alias of ticket.aliases)
            db.prepare(`INSERT INTO import_ticket_aliases (ticket_id, alias) VALUES (?, ?) ON CONFLICT DO NOTHING`).run(
              old,
              alias,
            );
          // Historical rows remain append-only. New comments/events are reconciled below.
          reconcileChildren(ticket, old);
          continue;
        }
        db.prepare(
          "UPDATE ticket_counter SET last_number = max(last_number, (SELECT coalesce(max(number), 0) FROM tickets)) + 1 WHERE id = 1",
        ).run();
        const number = (db.prepare("SELECT last_number AS n FROM ticket_counter WHERE id = 1").get() as { n: number })
          .n;
        const id = randomUUID();
        const author = personId(ticket.createdByKey, ticket.sourceKey);
        const archive = ticket.archiveReason ?? null;
        const events = [...ticket.history].sort((a, b) => a.at - b.at || a.sourceKey.localeCompare(b.sourceKey));
        db.prepare(
          `INSERT INTO tickets (id, number, key, space_id, type_id, status_id, outcome, title, description, priority, tags,
        start_date, end_date, archived_at, archive_reason, created_by, updated_by, created_at, updated_at, status_changed_at, legacy_number, root_position, history_incomplete)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          number,
          `${keyPrefix}-${number}`,
          space.id,
          type.id,
          status.id,
          outcome,
          ticket.title,
          ticket.description,
          priority,
          JSON.stringify(ticket.tags),
          ticket.startDate ?? null,
          ticket.endDate ?? null,
          archive ? ticket.updatedAt : null,
          archive,
          author,
          author,
          ticket.createdAt,
          ticket.updatedAt,
          importedStatusTime(
            ticket,
            status.id,
            ticket.history.some((event) => event.field === "status") ? ticket.updatedAt : ticket.createdAt,
          ),
          ticket.legacyNumber,
          numbering.rootPosition(space.id),
          ticket.historyIncomplete ? 1 : 0,
        );
        tree.addNode(id);
        spaces.add(space.id);
        inserted.add(id);
        targets.set(ticket.sourceKey, id);
        save("ticket", ticket.sourceKey, id, ticket);
        for (const [role, keys] of [
          ["assignee", ticket.assigneeKeys],
          ["watcher", ticket.watcherKeys],
        ] as const) {
          keys.forEach((key, position) => {
            const user = personId(key, ticket.sourceKey);
            if (user)
              db.prepare(
                `INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
              ).run(id, user, role, position);
          });
        }
        const actor = (key?: string) => {
          const user = personId(key, ticket.sourceKey);
          const name = user
            ? (db.prepare("SELECT name FROM users WHERE id = ?").get(user) as { name: string }).name
            : null;
          return { id: user, name, source: "system" as const, detail: `import:taiga` };
        };
        history.record(
          id,
          actor(ticket.createdByKey),
          [{ field: "created", from: null, to: { raw: ticket.title, text: ticket.title } }],
          ticket.createdAt,
        );
        // A baseline plus original transitions yields complete status periods in the normal history reader.
        const firstStatus = events.find((event) => event.field === "status");
        const statusName = (value: unknown, text?: string) =>
          text ??
          (typeof value === "string"
            ? value
            : value && typeof value === "object" && "name" in value
              ? String(value.name)
              : "");
        const baseline = firstStatus ? statusFor(ticket, statusName(firstStatus.from, firstStatus.fromText)) : status;
        if (baseline)
          history.record(
            id,
            actor(ticket.createdByKey),
            [{ field: "status", from: null, to: history.statusValue(baseline.id) }],
            ticket.createdAt,
          );
        else if (!firstStatus || firstStatus.from !== null || firstStatus.at !== ticket.createdAt) {
          loss("history", ticket.sourceKey, "Initial historical status could not be mapped");
          db.prepare("UPDATE tickets SET history_incomplete = 1 WHERE id = ?").run(id);
        }
        reconcileChildren(ticket, id);
        for (const alias of ticket.aliases)
          db.prepare(`INSERT INTO import_ticket_aliases (ticket_id, alias) VALUES (?, ?)  ON CONFLICT DO NOTHING`).run(
            id,
            alias,
          );
      }
      for (const relation of input.relations) {
        if (existing("link", relation.sourceKey, relation)) continue;
        const from = targets.get(relation.fromKey);
        const to = targets.get(relation.toKey);
        if (!from || !to || from === to) {
          loss("link", relation.sourceKey, "Missing or invalid relation endpoint");
          continue;
        }
        // A new source relation must not resurrect a relation removed by local work.
        if (!inserted.has(from) || !inserted.has(to)) {
          loss(
            "link",
            relation.sourceKey,
            "Existing ticket relationships retained; new source relation requires review",
          );
          continue;
        }
        const at = ticketBySource.get(relation.fromKey)?.createdAt ?? now;
        if (relation.kind === "parent") {
          if (tree.isAncestorOrSelf(to, from)) {
            loss("link", relation.sourceKey, "Cyclic hierarchy rejected");
            continue;
          }
          const disallowed = db
            .prepare(
              `SELECT 1 FROM tickets c JOIN spaces sp ON sp.id = c.space_id JOIN tickets p ON p.id = ?
          WHERE c.id = ? AND sp.enforce_subordination = 1 AND NOT EXISTS
          (SELECT 1 FROM ticket_type_parents tp WHERE tp.type_id = c.type_id AND tp.parent_type_id = p.type_id)`,
            )
            .get(from, to);
          if (disallowed) {
            loss("link", relation.sourceKey, "Hierarchy violates configured type subordination");
            continue;
          }
          tree.link(from, to, null);
          db.prepare("UPDATE ticket_parents SET created_at = ? WHERE parent_id = ? AND child_id = ?").run(at, from, to);
          save("link", relation.sourceKey, `${from}:${to}`, relation);
        } else {
          const type = db
            .prepare("SELECT id, symmetric FROM link_types WHERE key = ? AND is_test = 0")
            .get(relation.kind) as { id: string; symmetric: number } | undefined;
          if (!type) {
            loss("link", relation.sourceKey, "Missing configured relation type");
            continue;
          }
          const [left, right] = type.symmetric ? ([from, to].sort() as [string, string]) : [from, to];
          const prior = db
            .prepare("SELECT id FROM ticket_links WHERE type_id = ? AND from_id = ? AND to_id = ?")
            .get(type.id, left, right) as { id: string } | undefined;
          const id = prior?.id ?? randomUUID();
          if (!prior)
            db.prepare("INSERT INTO ticket_links (id, type_id, from_id, to_id, created_at) VALUES (?, ?, ?, ?, ?)").run(
              id,
              type.id,
              left,
              right,
              at,
            );
          save("link", relation.sourceKey, id, relation);
        }
      }
      numbering.renumber({ spaces: [...spaces] }, null, false);
      return targets;
    })
    .immediate();
  for (const entry of entries) report(entry);
  return result;
}
