import { forEachSeries } from "../db/series.js";
import { jsonExtract } from "../db/product-sql.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import type { HistoryValue } from "@yourtask/contracts";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "../db/index.js";
import { historyService } from "../tickets/history.js";
import { numberingService } from "../tickets/numbering.js";
import { treeStore } from "../tickets/tree.js";
import type { ImportKind, ReportImport, TaigaImport, TaigaOptions, TaigaTicket } from "./model.js";

export interface TaigaWriterOptions {
  keyPrefix?: string;
  namespace?: string;
  createSpaces?: boolean;
  projectMap?: TaigaOptions["projectMap"];
  /** Explicit catalog matches only; email/name similarities never grant an account identity. */
  peopleMap?: Record<string, string>;
  /** Confirmed immutable YourSpace subjects; new local projections remain inactive until catalog activation. */
  spacePeopleMap?: Record<string, string>;
  /** Reviewed Taiga source keys whose Space accounts await first activation. */
  pendingSpacePeople?: string[];
}
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Non-destructive importer. The immediate transaction serializes identity checks and key allocation. */
export async function writeTaiga(
  db: Database,
  input: TaigaImport,
  report: ReportImport,
  options: TaigaWriterOptions = {},
) {
  const keyPrefix = options.keyPrefix ?? "AOS";
  if (!/^[A-Z][A-Z0-9_]*$/.test(keyPrefix)) throw new Error("Invalid ticket key prefix");
  if (options.createSpaces !== undefined && typeof options.createSpaces !== "boolean")
    throw new Error("createSpaces must be a boolean");
  if (
    options.pendingSpacePeople !== undefined &&
    (!Array.isArray(options.pendingSpacePeople) ||
      options.pendingSpacePeople.some((key) => typeof key !== "string" || !key.trim()))
  )
    throw new Error("pendingSpacePeople must be an array of Taiga person source keys");
  const pendingKeys = new Set(options.pendingSpacePeople ?? []);
  for (const key of pendingKeys) {
    if (!input.people.some((person) => person.sourceKey === key) || !options.spacePeopleMap?.[key])
      throw new Error(`Pending person requires a source person and confirmed spacePeopleMap subject: ${key}`);
  }
  const entries: Parameters<ReportImport>[0][] = [];
  const emit: ReportImport = (entry) => entries.push(entry);
  const result = await db
    .transaction(async () => {
      const now = Date.now();
      const lookup = db.prepare(
        "SELECT target_id, fingerprint, target_version FROM import_records WHERE kind = ? AND source_key = ?",
      );
      const remember = db.prepare(
        "INSERT INTO import_records (kind, source_key, target_id, fingerprint, imported_at, target_version) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const existing = async (kind: ImportKind, key: string, value: unknown) => {
        const row = (await lookup.get(kind, key)) as { target_id: string; fingerprint: string } | undefined;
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
      const save = async (kind: ImportKind, key: string, target: string, value: unknown) => {
        await remember.run(kind, key, target, fingerprint(value), now, kind === "ticket" ? 1 : null);
        emit({ kind, sourceKey: key, state: "created", targetId: target });
      };
      const loss = (kind: ImportKind, sourceKey: string, message: string) =>
        emit({ kind, sourceKey, state: "loss", message });
      if (options.createSpaces) {
        const mappings = Object.entries(options.projectMap ?? {});
        if (!mappings.length) throw new Error("createSpaces requires an explicit projectMap");
        const slugs = new Set<string>();
        for (const [project, mapping] of mappings) {
          if (
            !project.trim() ||
            !mapping ||
            typeof mapping.spaceSlug !== "string" ||
            !/^[a-z0-9][a-z0-9-]{0,59}$/.test(mapping.spaceSlug)
          )
            throw new Error(`Invalid isolated space mapping: ${project}`);
          if (
            mapping.spaceName !== undefined &&
            (typeof mapping.spaceName !== "string" || !mapping.spaceName.trim() || mapping.spaceName.length > 200)
          )
            throw new Error(`Invalid isolated space name: ${project}`);
          if (slugs.has(mapping.spaceSlug)) throw new Error(`Projects must use separate spaces: ${mapping.spaceSlug}`);
          slugs.add(mapping.spaceSlug);
        }
        for (const ticket of input.tickets) {
          const mapping = Object.hasOwn(options.projectMap!, ticket.project)
            ? options.projectMap![ticket.project]
            : undefined;
          if (!mapping || mapping.spaceSlug !== ticket.spaceSlug)
            throw new Error(`Ticket requires an explicit matching project-name mapping: ${ticket.sourceKey}`);
          const imported = (await lookup.get("ticket", ticket.sourceKey)) as { target_id: string } | undefined;
          const local =
            imported &&
            ((await db.prepare("SELECT space_id FROM tickets WHERE id = ?").get(imported.target_id)) as
              | { space_id: string }
              | undefined);
          if (local) {
            const space = (await db.prepare("SELECT slug FROM spaces WHERE id = ?").get(local.space_id)) as
              | { slug: string }
              | undefined;
            if (space?.slug !== mapping.spaceSlug)
              throw new Error(`Isolated import cannot move an existing ticket: ${ticket.sourceKey}`);
          }
        }
        for (const [project, mapping] of mappings) {
          // Keep this identity separate from adapter project reports, whose identity can be an ID or slug.
          const sourceKey = [options.namespace ?? "taiga", "project-space", project].map(encodeURIComponent).join(":");
          const definition = { spaceSlug: mapping.spaceSlug, spaceName: mapping.spaceName?.trim() ?? project };
          const imported = (await lookup.get("project", sourceKey)) as
            | { target_id: string; fingerprint: string }
            | undefined;
          const space = (await db.prepare("SELECT id, is_test FROM spaces WHERE slug = ?").get(mapping.spaceSlug)) as
            | { id: string; is_test: number }
            | undefined;
          if (imported) {
            if (
              !space ||
              space.is_test ||
              space.id !== imported.target_id ||
              imported.fingerprint !== fingerprint(definition)
            )
              throw new Error(`Imported space mapping changed or target unavailable: ${project}`);
            emit({ kind: "project", sourceKey, state: "unchanged", targetId: space.id });
          } else {
            if (space) throw new Error(`Isolated space slug is already in use: ${mapping.spaceSlug}`);
            const id = randomUUID();
            await db
              .prepare("INSERT INTO spaces (id, slug, name, is_test, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)")
              .run(id, mapping.spaceSlug, definition.spaceName, now, now);
            await save("project", sourceKey, id, definition);
          }
        }
      }
      const people = new Map<string, string>();
      for (const person of input.people) {
        let id = await existing("person", person.sourceKey, person);
        const mappedId = options.peopleMap?.[person.sourceKey];
        const subject = options.spacePeopleMap?.[person.sourceKey];
        if (mappedId !== undefined && (typeof mappedId !== "string" || !mappedId.trim()))
          throw new Error(`Invalid catalog match: ${person.sourceKey}`);
        if (subject !== undefined && (typeof subject !== "string" || !subject.trim() || subject !== subject.trim()))
          throw new Error(`Invalid YourSpace subject: ${person.sourceKey}`);
        if (id && mappedId && id !== mappedId) throw new Error(`Imported person mapping changed: ${person.sourceKey}`);
        const bySubject = subject
          ? ((await db.prepare("SELECT id, is_test FROM users WHERE yourspace_subject = ?").get(subject)) as
              | { id: string; is_test: number }
              | undefined)
          : undefined;
        if (bySubject && (bySubject.is_test || ((id || mappedId) && bySubject.id !== (id || mappedId))))
          throw new Error(
            `Conflicting YourSpace mapping: ${person.sourceKey}; the subject is already bound to another Task person. Review the auto-synced target and both approved maps; automatic merging is disabled`,
          );
        const target = id || mappedId || bySubject?.id;
        let pending = !id && pendingKeys.has(person.sourceKey);
        if (target) {
          const local = (await db
            .prepare("SELECT yourspace_subject, deactivated_at FROM users WHERE id = ? AND is_test = 0")
            .get(target)) as { yourspace_subject: string | null; deactivated_at: number | null } | undefined;
          if (!local) throw new Error(`Unknown catalog match: ${person.sourceKey}`);
          if (subject && local.yourspace_subject !== subject) {
            // Binding a pre-existing local identity requires both independently approved maps.
            if (local.yourspace_subject || mappedId !== target)
              throw new Error(`Conflicting YourSpace mapping: ${person.sourceKey}`);
            await db
              .prepare("UPDATE users SET yourspace_subject = ?, catalog_match = 'manual', updated_at = ? WHERE id = ?")
              .run(subject, now, target);
            pending = pendingKeys.has(person.sourceKey);
          }
        }
        if (!id) {
          id = target;
          if (!id) {
            id = randomUUID();
            await db
              .prepare(
                `INSERT INTO users (id, name, email, role, locale, is_test, deactivated_at, catalog_match, yourspace_subject, created_at, updated_at)
            VALUES (?, ?, ?, 'member', 'ru', 0, ?, ?, ?, ?, ?)`,
              )
              .run(
                id,
                person.name,
                person.email ?? null,
                now,
                subject ? "manual" : "unresolved",
                subject ?? null,
                now,
                now,
              );
            // A new local projection starts inactive even for an active Space member.
            // Retain assignments until the directory has confirmed the new identity.
            pending = !!subject;
            if (!subject)
              loss(
                "person",
                person.sourceKey,
                "Created inactive historical person; catalog account mapping requires review",
              );
          }
          await save("person", person.sourceKey, id, person);
        }
        if (pending) {
          await db
            .prepare("UPDATE users SET deactivated_at = COALESCE(deactivated_at, ?), updated_at = ? WHERE id = ?")
            .run(now, now, id);
          await db
            .prepare("UPDATE import_records SET metadata = ? WHERE kind = 'person' AND source_key = ?")
            .run('{"spacePending":true}', person.sourceKey);
        }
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
      const statusFor = async (ticket: TaigaTicket, name: string) =>
        (await db
          .prepare(
            `SELECT s.id, s.name, s.category, s.outcomes FROM scheme_statuses s
      JOIN status_schemes sc ON sc.id = s.scheme_id JOIN ticket_types t ON t.id = sc.type_id
      JOIN spaces sp ON sp.slug = ? WHERE t.key = ? AND sc.id =
      (SELECT id FROM status_schemes WHERE type_id = t.id AND (space_id = sp.id OR space_id IS NULL) ORDER BY space_id IS NULL LIMIT 1)
      AND lower(s.name) = lower(?)`,
          )
          .get(ticket.spaceSlug, ticket.typeKey, name)) as
          | { id: string; name: string; category: string; outcomes: string }
          | undefined;
      // Partial source histories can end before the effective current status. Such an event
      // cannot date the current status; retain an unchanged local period or use source updatedAt.
      async function importedStatusTime(ticket: TaigaTicket, statusId: string, fallback: number) {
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
        return (await statusFor(ticket, name))?.id === statusId ? latest.at : fallback;
      }
      async function reconcileChildren(ticket: TaigaTicket, id: string) {
        const events = [...ticket.history].sort((a, b) => a.at - b.at || a.sourceKey.localeCompare(b.sourceKey));
        const statusName = (value: unknown, text?: string) =>
          text ??
          (typeof value === "string"
            ? value
            : value && typeof value === "object" && "name" in value
              ? String(value.name)
              : "");
        const actor = async (key?: string) => {
          const user = personId(key, ticket.sourceKey);
          const name = user
            ? ((await db.prepare("SELECT name FROM users WHERE id = ?").get(user)) as { name: string }).name
            : null;
          return { id: user, name, source: "system" as const, detail: `import:taiga` };
        };
        for (const event of events) {
          if (await existing("history", event.sourceKey, event)) continue;
          let from: HistoryValue | null =
            event.from === null ? null : { raw: event.from, text: event.fromText ?? String(event.from) };
          let to: HistoryValue | null =
            event.to === null ? null : { raw: event.to, text: event.toText ?? String(event.to) };
          if (event.field === "status") {
            const before = await statusFor(ticket, statusName(event.from, event.fromText));
            const after = await statusFor(ticket, statusName(event.to, event.toText));
            if (!after || (event.from !== null && !before)) {
              loss("history", event.sourceKey, "Historical status has no workflow mapping; event skipped");
              await db.prepare("UPDATE tickets SET history_incomplete = 1 WHERE id = ?").run(id);
              continue;
            }
            from = before ? await history.statusValue(before.id) : null;
            to = await history.statusValue(after.id);
          }
          await history.record(id, await actor(event.actorKey), [{ field: event.field, from, to }], event.at);
          await save("history", event.sourceKey, id, event);
        }
        if (ticket.historyIncomplete)
          loss("history", ticket.sourceKey, "Source history unavailable or incomplete; current status is a snapshot");
        for (const comment of ticket.comments) {
          if (await existing("comment", comment.sourceKey, comment)) continue;
          const commentId = randomUUID();
          const user = personId(comment.authorKey, ticket.sourceKey);
          const name = user
            ? ((await db.prepare("SELECT name FROM users WHERE id = ?").get(user)) as { name: string }).name
            : "Unknown Taiga author";
          await db
            .prepare(
              "INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, body, created_at, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .run(commentId, id, user, name, comment.body, comment.createdAt, comment.editedAt ?? null);
          await save("comment", comment.sourceKey, commentId, comment);
        }
      }
      for (const ticket of input.tickets) {
        const imported = (await lookup.get("ticket", ticket.sourceKey)) as
          | { target_id: string; fingerprint: string; target_version: number | null }
          | undefined;
        const old = imported?.target_id;
        if (old) {
          const local = (await db
            .prepare("SELECT version, deleted_at, purged_at FROM tickets WHERE id = ?")
            .get(old)) as { version: number; deleted_at: number | null; purged_at: number | null } | undefined;
          if (!local) throw new Error(`Imported ticket target missing: ${ticket.sourceKey}`);
          targets.set(ticket.sourceKey, old);
          for (const sourceKey of ticket.restrictedCommentKeys ?? []) {
            const record = (await lookup.get("comment", sourceKey)) as { target_id: string } | undefined;
            if (!record) continue;
            const hidden = await db
              .prepare(
                "UPDATE ticket_comments SET body = '', deleted_at = ? WHERE id = ? AND ticket_id = ? AND deleted_at IS NULL",
              )
              .run(now, record.target_id, old);
            if (hidden.changes) {
              await db.prepare("DELETE FROM comment_mentions WHERE comment_id = ?").run(record.target_id);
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
              const record = (await lookup.get("comment", comment.sourceKey)) as { target_id: string } | undefined;
              const present =
                record &&
                (await db
                  .prepare("SELECT 1 FROM ticket_comments WHERE id = ? AND deleted_at IS NULL")
                  .get(record.target_id));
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
        const space = (await db.prepare("SELECT id, is_test FROM spaces WHERE slug = ?").get(ticket.spaceSlug)) as
          | { id: string; is_test: number }
          | undefined;
        const type = (await db
          .prepare("SELECT id FROM ticket_types WHERE key = ? AND is_test = 0")
          .get(ticket.typeKey)) as { id: string } | undefined;
        const status = await statusFor(ticket, ticket.statusName);
        if (!space || space.is_test || !type || !status) {
          if (options.createSpaces)
            throw new Error(`Invalid space, type or workflow status for isolated import: ${ticket.sourceKey}`);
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
          const before = (await db
            .prepare(
              "SELECT space_id, type_id, title, description, priority, tags, start_date, end_date, status_id, status_changed_at FROM tickets WHERE id = ?",
            )
            .get(old)) as {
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
            (await db.prepare("SELECT 1 FROM ticket_parents WHERE parent_id = ? OR child_id = ?").get(old, old))
          ) {
            loss("ticket", ticket.sourceKey, "Source type/space change affects an existing hierarchy; review required");
            continue;
          }
          const roadmap = (await db
            .prepare(
              `SELECT max(CASE WHEN ${jsonExtract(db)}(metadata, '$.startDate') IS NOT NULL THEN 1 ELSE 0 END) AS "ownsStart",
                    max(CASE WHEN ${jsonExtract(db)}(metadata, '$.endDate') IS NOT NULL THEN 1 ELSE 0 END) AS "ownsEnd"
              FROM import_records WHERE kind = 'roadmap' AND target_id = ?`,
            )
            .get(old)) as { ownsStart: number | null; ownsEnd: number | null };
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
          await history.record(
            old,
            { id: null, name: null, source: "system", detail: "import:taiga:update" },
            changes,
            ticket.updatedAt,
          );
          const author = personId(ticket.createdByKey, ticket.sourceKey);
          const archive = ticket.archiveReason ?? null;
          await db
            .prepare(
              `UPDATE tickets SET space_id = ?, type_id = ?, status_id = ?, outcome = ?, title = ?, description = ?, priority = ?, tags = ?,
          start_date = ?, end_date = ?, archived_at = ?, archive_reason = ?, updated_by = ?, updated_at = ?, status_changed_at = ?,
          legacy_number = ?, history_incomplete = ?, version = version + 1 WHERE id = ?`,
            )
            .run(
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
              await importedStatusTime(
                ticket,
                status.id,
                before.status_id === status.id ? before.status_changed_at : ticket.updatedAt,
              ),
              ticket.legacyNumber,
              ticket.historyIncomplete ? 1 : 0,
              old,
            );
          await db.prepare("DELETE FROM ticket_people WHERE ticket_id = ?").run(old);
          for (const [role, keys] of [
            ["assignee", ticket.assigneeKeys],
            ["watcher", ticket.watcherKeys],
          ] as const)
            await forEachSeries(keys, async (key, position) => {
              const user = personId(key, ticket.sourceKey);
              if (user)
                await db
                  .prepare(
                    `INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
                  )
                  .run(old, user, role, position);
            });
          await db
            .prepare(
              "UPDATE import_records SET fingerprint = ?, target_version = (SELECT version FROM tickets WHERE id = ?), imported_at = ? WHERE kind = 'ticket' AND source_key = ?",
            )
            .run(fingerprint(ticket), old, now, ticket.sourceKey);
          await db
            .prepare(
              `UPDATE import_records SET target_version = (SELECT version FROM tickets WHERE id = ?)
              WHERE kind = 'roadmap' AND target_id = ? AND target_version = ?`,
            )
            .run(old, old, imported.target_version);
          emit({ kind: "ticket", sourceKey: ticket.sourceKey, state: "updated", targetId: old });
          spaces.add(space.id);
          for (const alias of ticket.aliases)
            await db
              .prepare(`INSERT INTO import_ticket_aliases (ticket_id, alias) VALUES (?, ?) ON CONFLICT DO NOTHING`)
              .run(old, alias);
          // Historical rows remain append-only. New comments/events are reconciled below.
          await reconcileChildren(ticket, old);
          continue;
        }
        await db
          .prepare(
            `UPDATE ticket_counter SET last_number = ${isPostgresDatabase(db) ? "greatest" : "max"}(last_number, (SELECT coalesce(max(number), 0) FROM tickets)) + 1 WHERE id = 1`,
          )
          .run();
        const number = (
          (await db.prepare("SELECT last_number AS n FROM ticket_counter WHERE id = 1").get()) as { n: number }
        ).n;
        const id = randomUUID();
        const author = personId(ticket.createdByKey, ticket.sourceKey);
        const archive = ticket.archiveReason ?? null;
        const events = [...ticket.history].sort((a, b) => a.at - b.at || a.sourceKey.localeCompare(b.sourceKey));
        await db
          .prepare(
            `INSERT INTO tickets (id, number, key, space_id, type_id, status_id, outcome, title, description, priority, tags,
        start_date, end_date, archived_at, archive_reason, created_by, updated_by, created_at, updated_at, status_changed_at, legacy_number, root_position, history_incomplete)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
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
            await importedStatusTime(
              ticket,
              status.id,
              ticket.history.some((event) => event.field === "status") ? ticket.updatedAt : ticket.createdAt,
            ),
            ticket.legacyNumber,
            await numbering.rootPosition(space.id),
            ticket.historyIncomplete ? 1 : 0,
          );
        await tree.addNode(id);
        spaces.add(space.id);
        inserted.add(id);
        targets.set(ticket.sourceKey, id);
        await save("ticket", ticket.sourceKey, id, ticket);
        for (const [role, keys] of [
          ["assignee", ticket.assigneeKeys],
          ["watcher", ticket.watcherKeys],
        ] as const) {
          await forEachSeries(keys, async (key, position) => {
            const user = personId(key, ticket.sourceKey);
            if (user)
              await db
                .prepare(
                  `INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
                )
                .run(id, user, role, position);
          });
        }
        const actor = async (key?: string) => {
          const user = personId(key, ticket.sourceKey);
          const name = user
            ? ((await db.prepare("SELECT name FROM users WHERE id = ?").get(user)) as { name: string }).name
            : null;
          return { id: user, name, source: "system" as const, detail: `import:taiga` };
        };
        await history.record(
          id,
          await actor(ticket.createdByKey),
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
        const baseline = firstStatus
          ? await statusFor(ticket, statusName(firstStatus.from, firstStatus.fromText))
          : status;
        if (baseline)
          await history.record(
            id,
            await actor(ticket.createdByKey),
            [{ field: "status", from: null, to: await history.statusValue(baseline.id) }],
            ticket.createdAt,
          );
        else if (!firstStatus || firstStatus.from !== null || firstStatus.at !== ticket.createdAt) {
          loss("history", ticket.sourceKey, "Initial historical status could not be mapped");
          await db.prepare("UPDATE tickets SET history_incomplete = 1 WHERE id = ?").run(id);
        }
        await reconcileChildren(ticket, id);
        for (const alias of ticket.aliases)
          await db
            .prepare(`INSERT INTO import_ticket_aliases (ticket_id, alias) VALUES (?, ?)  ON CONFLICT DO NOTHING`)
            .run(id, alias);
      }
      for (const relation of input.relations) {
        if (await existing("link", relation.sourceKey, relation)) continue;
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
          if (await tree.isAncestorOrSelf(to, from)) {
            loss("link", relation.sourceKey, "Cyclic hierarchy rejected");
            continue;
          }
          const disallowed = await db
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
          await tree.link(from, to, null);
          await db
            .prepare("UPDATE ticket_parents SET created_at = ? WHERE parent_id = ? AND child_id = ?")
            .run(at, from, to);
          await save("link", relation.sourceKey, `${from}:${to}`, relation);
        } else {
          const type = (await db
            .prepare('SELECT id, "symmetric" FROM link_types WHERE key = ? AND is_test = 0')
            .get(relation.kind)) as { id: string; symmetric: number } | undefined;
          if (!type) {
            loss("link", relation.sourceKey, "Missing configured relation type");
            continue;
          }
          const [left, right] = type.symmetric ? ([from, to].sort() as [string, string]) : [from, to];
          const prior = (await db
            .prepare("SELECT id FROM ticket_links WHERE type_id = ? AND from_id = ? AND to_id = ?")
            .get(type.id, left, right)) as { id: string } | undefined;
          const id = prior?.id ?? randomUUID();
          if (!prior)
            await db
              .prepare("INSERT INTO ticket_links (id, type_id, from_id, to_id, created_at) VALUES (?, ?, ?, ?, ?)")
              .run(id, type.id, left, right, at);
          await save("link", relation.sourceKey, id, relation);
        }
      }
      await numbering.renumber({ spaces: [...spaces] }, null, false);
      return targets;
    })
    .immediate();
  for (const entry of entries) report(entry);
  return result;
}
