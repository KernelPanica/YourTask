import { assertTypeCreationEnabled } from "./type-retirement.js";
import { activateConditionalRules, conditionalTarget } from "./workflow-conditions.js";
import {
  readDescriptionSection,
  writeDescriptionSection,
  CANCELLED_OUTCOME,
  canTransition,
  PRIORITIES,
  mapStatusOnTypeChange,
  type ArchiveReason,
  type BulkEditInput,
  type ChecklistItem,
  type Right,
  type StatusScheme,
  type Ticket,
  type TicketCreateInput,
  type FieldValue,
  type TicketPatch,
  type TicketTransition,
  type TicketSummary,
  type TitleOnlyTicket,
  type Visibility,
  type VisibilityInput,
  type WorkflowStatus,
} from "@yourtask/contracts";
import { randomUUID } from "node:crypto";
import { accessService, forbidden, type TicketAccess, type ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import { runAutomations } from "../automations/service.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";
import { ticketWrite } from "../db/request-scheduling.js";
import { forEachSeries, mapSeries } from "../db/series.js";
import { visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { notifier } from "../notifications/service.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { json, placeholders } from "../ticket-types/common.js";
import { schemeService } from "../ticket-types/schemes.js";
import { typeService } from "../ticket-types/types.js";
import { enforceWip } from "../wip/service.js";
import { absencePeople, isAbsenceType } from "./absence.js";
import { basicEdits, type BasicPatch } from "./basic-edits.js";
import { historyService, type HistoryActor } from "./history.js";
import { numberingService } from "./numbering.js";
import { rollupService } from "./rollups.js";
import { notifyShared } from "./shared-meta.js";
import { ticketEditing } from "./ticket-editing.js";
import { ticketHierarchyMutations } from "./ticket-hierarchy-mutations.js";
import { ticketInsertion, type CreationOrigin } from "./ticket-insertion.js";
import type { TicketMutation } from "./ticket-mutation.js";
import { ticketNotifications } from "./ticket-notifications.js";
import { ticketReadService } from "./ticket-read.js";
import { assertTicketRequirements } from "./ticket-requirements.js";
import { progressOf, type TicketRow } from "./ticket-row.js";
import { ticketWorkflow } from "./ticket-workflow.js";
import { tqlService } from "./tql-service.js";
import { treeStore } from "./tree.js";
export { progressOf } from "./ticket-row.js";
export type { TicketRow } from "./ticket-row.js";

/**
 * Тикеты (R-2.5, R-2.6, R-2.10, R-2.11, R-3.1; YT-06, docs/adr/0012).
 * Каждое чтение и изменение проверяет права и видимость (R-2.20, R-3.2; YT-08, docs/adr/0014).
 * Каждое изменение проверяет версию: устаревшая правка не сохраняется, клиент получает актуальное
 * состояние и сам показывает, что изменилось (R-3.1). Изменение пересчитывает свёртки предков (YT-10).
 */

type Role = "assignee" | "customer" | "tester" | "watcher";

export function ticketService(
  db: Database,
  keyPrefix: string,
  mutationSource?: Pick<HistoryActor, "source" | "detail">,
) {
  const automationTickets = (source?: Pick<HistoryActor, "source" | "detail">) => ticketService(db, keyPrefix, source);
  const matchWipBoard = async (viewer: UserRow, query: string, spaceId: string) => {
    const tql = tqlService(db, service);
    return (await tql.match(viewer, await tql.parse(query), { spaceId })).ids;
  };
  const types = typeService(db);
  const schemes = schemeService(db);
  const history = historyService(db);
  const access = accessService(db);
  const tree = treeStore(db);
  const rollups = rollupService(db, tree, history);
  const numbering = numberingService(db, tree, history);

  /** Тикет по ключу или id; тестовые видны только тестовым (docs/adr/0006). Права — отдельно. */
  async function baseRow(viewer: UserRow, keyOrId: string): Promise<TicketRow | undefined> {
    return (await db
      .prepare(
        `SELECT t.* FROM tickets original
         LEFT JOIN ticket_redirects redirect ON redirect.source_id = original.id
         JOIN tickets t ON t.id = coalesce(redirect.target_id, original.id)
         WHERE (original.key = ? OR original.id = ?) AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`,
      )
      .get(keyOrId.toUpperCase(), keyOrId)) as TicketRow | undefined;
  }

  /** Удалённый тикет (в корзине или очищенный) по ключу или id — для корзины и понятной ошибки. */
  async function deletedRow(viewer: UserRow, keyOrId: string): Promise<TicketRow | undefined> {
    return (await db
      .prepare(
        `SELECT t.* FROM tickets t WHERE (t.key = ? OR t.id = ?) AND t.deleted_at IS NOT NULL AND ${visibleSql(viewer, "t.is_test")}`,
      )
      .get(keyOrId.toUpperCase(), keyOrId)) as TicketRow | undefined;
  }

  /**
   * Ссылка на удалённый тикет объясняет, что с ним: «в корзине» (с правом вернуть) или «удалён окончательно».
   * Тому, кто тикет не видел бы, — обычный 404 (R-2.17).
   */
  async function explainDeleted(viewer: UserRow, keyOrId: string, ctx?: ViewerContext): Promise<never> {
    const gone = await deletedRow(viewer, keyOrId);
    const acc = gone ? await access.evaluate(viewer, gone.id, ctx) : null;
    if (!gone || !acc || acc.level === "none") throw new AppError(404, "not_found", "Ticket not found");
    if (gone.purged_at !== null) {
      throw new AppError(410, "ticket_purged", `${gone.key} was deleted for good; its key is never reused`, undefined, {
        ticket: { key: gone.key, title: gone.title },
      });
    }
    throw new AppError(404, "ticket_in_trash", `${gone.key} is in the trash`, undefined, {
      ticket: {
        key: gone.key,
        title: gone.title,
        deletedAt: new Date(gone.deleted_at as number).toISOString(),
        deletedBy: await personRef(gone.deleted_by),
        canRestore: acc.rights.has("restore"),
      },
    });
  }

  const titleOnly = (item: TicketRow): TitleOnlyTicket => ({
    key: item.key,
    title: item.title,
    typeId: item.type_id,
    progress: progressOf(item),
  });

  /**
   * Тикет, доступный зрителю. Недоступный — 404, как несуществующий (R-2.17).
   * «Только заголовок» — 403 с названием и прогрессом: содержимое не отдаётся (R-2.20).
   */
  async function load(
    viewer: UserRow,
    keyOrId: string,
    ctx?: ViewerContext,
  ): Promise<{ row: TicketRow; acc: TicketAccess }> {
    const found = await baseRow(viewer, keyOrId);
    if (!found) return await explainDeleted(viewer, keyOrId, ctx);
    const acc = await access.evaluate(viewer, found.id, ctx);
    if (acc.level === "none") throw new AppError(404, "not_found", "Ticket not found");
    if (acc.level === "title") {
      throw new AppError(
        403,
        "ticket_title_only",
        "Only the title of this ticket is open to you. Ask the people on its access list for the content.",
        undefined,
        { ticket: titleOnly(found) },
      );
    }
    return { row: found, acc };
  }

  function requireRight(acc: TicketAccess, right: Right) {
    if (!acc.rights.has(right)) throw forbidden(right);
  }

  // Archiving removes a card from the active board without changing its status.
  function archiveDenied(acc: TicketAccess) {
    return acc.level === "full" && acc.rights.has("archive") ? undefined : ("archive" as const);
  }

  const { personRef, snapshot, coverage, related, visibilityOf, linksFor, hydrate, summaries } = ticketReadService(
    db,
    access,
    tree,
    numbering,
    archiveDenied,
  );

  /** Устаревшая версия не сохраняется: в ответе — актуальный тикет (R-3.1). */
  async function versionConflict(viewer: UserRow, current: TicketRow) {
    return new AppError(
      409,
      "version_conflict",
      "The ticket was changed by someone else. Review the current version and apply your change again.",
      undefined,
      { current: await hydrate(viewer, current) },
    );
  }
  async function checkVersion(viewer: UserRow, current: TicketRow, version: number) {
    if (current.version !== version) throw await versionConflict(viewer, current);
  }

  const byId = async (id: string) => (await db.prepare("SELECT * FROM tickets WHERE id = ?").get(id)) as TicketRow;
  const actorOf = (viewer: UserRow, detail?: string | null): HistoryActor => ({
    id: viewer.id,
    name: viewer.name,
    source: mutationSource?.source ?? "person",
    detail: detail ?? mutationSource?.detail ?? null,
  });

  const { notifyStatus, notifyAbsence } = ticketNotifications(db, snapshot);

  // Bulk edits and merges read several tickets again after validation. Lock the selected
  // versions in a stable order before altering any of them (including via roll-ups).
  async function lockVersions(
    viewer: UserRow,
    inputs: (Pick<TicketRow, "id" | "version"> & Partial<Pick<TicketRow, "deleted_at">>)[],
    mode: "live" | "reviewed-with-trash" = "live",
  ) {
    if (!isPostgresDatabase(db) || !inputs.length) return;
    if (!db.inTransaction) throw new Error("Ticket locks require an active transaction");
    // A space transfer can retain soft-deleted cards. A restore must lock them before changing them.
    const filter = mode === "live" ? "deleted_at IS NULL" : "purged_at IS NULL";
    const locked = (await db
      .prepare(
        `SELECT id,version,deleted_at FROM tickets WHERE id IN (${inputs.map(() => "?").join(",")}) AND ${filter} ORDER BY id FOR UPDATE`,
      )
      .all(...inputs.map(({ id }) => id))) as Pick<TicketRow, "id" | "version" | "deleted_at">[];
    const byId = new Map(locked.map((row) => [row.id, row]));
    for (const { id, version, deleted_at } of inputs) {
      const current = byId.get(id);
      if (mode === "reviewed-with-trash" && (current?.version !== version || current.deleted_at !== deleted_at))
        throw new AppError(409, "conflict", "A reviewed ticket changed; create a new preview");
      if (current?.version !== version) throw await versionConflict(viewer, (await load(viewer, id)).row);
    }
  }

  // Validation can interleave with another request. Claim the exact version before changing
  // related rows so a stale submission cannot alter history, watchers or visibility.
  async function writeVersion(viewer: UserRow, current: TicketRow, sets: [string, unknown][], now = Date.now()) {
    await activateConditionalRules(db, {
      id: current.id,
      typeId: current.type_id,
      spaceId: current.space_id,
      tags: json<string[]>(current.tags, []),
      values: json<Record<string, FieldValue>>(current.field_values, {}),
    });
    const all: [string, unknown][] = [...sets, ["updated_at", now], ["updated_by", viewer.id]];
    const result = await db
      .prepare(
        `UPDATE tickets SET ${all.map(([column]) => `${column} = ?`).join(", ")}, version = version + 1
         WHERE id = ? AND version = ? AND deleted_at IS NULL`,
      )
      .run(...all.map(([, value]) => value), current.id, current.version);
    if (result.changes === 0) {
      const { row } = await load(viewer, current.id);
      throw await versionConflict(viewer, row);
    }
  }

  /**
   * Сохраняет изменение и пишет в журнал всё, что поменялось (R-2.25), в одной транзакции;
   * затем пересчитывает свёртки тикета и его предков (R-2.12).
   * before — состояние до изменения, если часть правок уже сделана в этой же транзакции (люди).
   */
  async function bump(
    current: TicketRow,
    viewer: UserRow,
    sets: [string, unknown][],
    before?: Ticket,
    wipReason?: string,
    writeRelated?: () => Promise<void>,
  ) {
    const { id, status_id: statusBefore } = current;
    const original = before ?? (await snapshot(current));
    const saved = await db.transaction(async () => {
      const now = Date.now();
      await writeVersion(viewer, current, sets, now);
      await writeRelated?.();
      const changed = await snapshot(await byId(id));
      await activateConditionalRules(db, changed);
      await enforceWip(db, viewer, original, changed, wipReason, matchWipBoard);
      await history.record(id, actorOf(viewer), await history.diff(original, changed), now);
      await rollups.recompute([id]);
      if (changed.statusId !== statusBefore)
        await runAutomations(db, keyPrefix, id, "status_changed", `${id}:status:${changed.version}`, automationTickets);
      return await byId(id);
    })();
    const absence = isAbsenceType(saved.type_id);
    if (absence) await notifyAbsence(viewer, id, "absence_changed");
    const statusAfter = saved.status_id;
    if (!absence && statusAfter !== statusBefore) await notifyStatus(viewer, id, statusBefore, statusAfter);
    if (sets.some(([field]) => field === "field_values")) {
      const after = json<Record<string, unknown>>(saved.field_values, {});
      if (original.values.team !== after.team) {
        for (const { parent_id } of (await db
          .prepare("SELECT parent_id FROM ticket_parents WHERE child_id=?")
          .all(id)) as {
          parent_id: string;
        }[]) {
          await notifyShared(db, parent_id, "shared_child_added", viewer.id, { childId: id });
        }
      }
    }
    if (sets.some(([field]) => field === "start_date" || field === "end_date" || field === "field_values")) {
      const nextValues = json<Record<string, unknown>>(saved.field_values, {});
      const previousDue = original.values.due_date ?? original.endDate;
      const nextDue = nextValues.due_date ?? saved.end_date;
      if (original.startDate !== saved.start_date || original.endDate !== saved.end_date || previousDue !== nextDue) {
        await notifyShared(db, id, "shared_dates_changed", viewer.id, {
          from: previousDue !== nextDue && typeof previousDue === "string" ? previousDue : null,
          to: previousDue !== nextDue && typeof nextDue === "string" ? nextDue : null,
        });
      }
    }
  }

  async function schemeFor(viewer: UserRow, item: Pick<TicketRow, "type_id" | "space_id">): Promise<StatusScheme> {
    return await schemes.get(viewer, item.type_id, item.space_id);
  }

  async function requirePeople(
    viewer: UserRow,
    ids: readonly string[],
    field: string,
    retained: readonly string[] = [],
  ) {
    const unique = [...new Set(ids)];
    const added = unique.filter((id) => !retained.includes(id));
    if (added.length === 0) return unique;
    const found = (await db
      .prepare(
        `SELECT id FROM users WHERE id IN (${placeholders(added)}) AND deactivated_at IS NULL AND ${visibleSql(viewer)}`,
      )
      .all(...added)) as { id: string }[];
    if (found.length !== added.length) {
      throw new AppError(400, "validation_failed", "Unknown or deactivated person", [
        { field, message: "choose active people from the directory" },
      ]);
    }
    return unique;
  }

  async function writePeople(ticketId: string, role: Role, ids: readonly string[]) {
    await db.prepare("DELETE FROM ticket_people WHERE ticket_id = ? AND role = ?").run(ticketId, role);
    const insert = db.prepare("INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, ?, ?)");
    await forEachSeries(ids, async (id, position) => await insert.run(ticketId, id, role, position));
  }

  /** Пункт-ребёнок ссылается только на настоящего ребёнка; его «готово» ставит свёртка. */
  async function cleanChecklist(ticketId: string, items: readonly ChecklistItem[]) {
    const seen = new Set<string>();
    const childKeys = new Set(
      (
        (await db
          .prepare("SELECT t.key FROM ticket_parents p JOIN tickets t ON t.id = p.child_id WHERE p.parent_id = ?")
          .all(ticketId)) as { key: string }[]
      ).map((row) => row.key),
    );
    return items
      .map((item) => {
        const childKey = item.childKey?.toUpperCase() ?? null;
        if (childKey && !childKeys.has(childKey)) {
          throw new AppError(400, "validation_failed", "A checklist item can point only to a child of this ticket", [
            { field: "checklist", message: `${childKey} is not a child` },
          ]);
        }
        return {
          id: item.id || randomUUID(),
          text: item.text.trim(),
          done: Boolean(item.done),
          ...(childKey ? { childKey } : {}),
        };
      })
      .filter((item) => item.text && !seen.has(item.id) && seen.add(item.id));
  }

  const { linkText, checkLink, attach, detach } = ticketHierarchyMutations(db, access, tree, history, actorOf);

  const insertTicket = ticketInsertion(db, keyPrefix, { snapshot, actorOf, requirePeople, writePeople });

  /** Право «Создавать» в пространстве (R-2.17: предлагаются только такие пространства). */
  async function requireCreate(viewer: UserRow, spaceId: string, ctx?: ViewerContext) {
    const space = await requireVisibleSpace(db, viewer, spaceId, ctx);
    if (!(await access.spaceRights(viewer, space.id, ctx)).has("create")) throw forbidden("create");
    return space;
  }

  const mutation = (): TicketMutation => ({
    actorOf,
    load,
    checkVersion,
    requireRight,
    snapshot,
    schemeFor,
    bump,
    get: (viewer, key) => service.get(viewer, key),
  });
  const editing = () => ticketEditing(db, access, types, mutation(), { requirePeople, writePeople, cleanChecklist });
  const workflow = () => ticketWorkflow(db, access, mutation());

  /** Строки списка глазами зрителя: «только заголовок» — без статуса, людей и приоритета (R-2.20). */
  const service = {
    access,
    tree,
    rollups,
    numbering,
    linksFor,
    history,
    schemeFor,
    baseRow,
    load,
    writeVersion,
    lockVersions,
    checkVersion,
    deletedRow,
    personRef,
    requireRight,
    snapshot,
    related,
    coverage,
    checkLink,
    attach,
    detach,
    async insertTicket(...args: Parameters<typeof insertTicket>) {
      return (await insertTicket(...args)).row;
    },
    requireCreate,
    /** Read-only preview uses the same fields, normalization, freeze rule and edit right as update. */
    async previewBotEdit(viewer: UserRow, keyOrId: string, version: number, patch: BasicPatch) {
      const { row: current, acc } = await load(viewer, keyOrId);
      await checkVersion(viewer, current, version);
      if (isAbsenceType(current.type_id)) {
        throw new AppError(422, "validation_failed", "Absence records require their dedicated editing form");
      }
      if (
        (patch.title !== undefined &&
          (typeof patch.title !== "string" || !patch.title.trim() || patch.title.length > 500)) ||
        (patch.description !== undefined &&
          (typeof patch.description !== "string" || patch.description.length > 100_000)) ||
        (patch.priority !== undefined && !PRIORITIES.includes(patch.priority))
      ) {
        throw new AppError(400, "validation_failed", "Use a valid title, description and priority");
      }
      const masked = await access.maskedFields(acc.profiles);
      if (Object.keys(patch).some((field) => masked.has(field))) {
        throw new AppError(403, "forbidden", "Some fields are hidden from your role");
      }
      const frozen = (await schemeFor(viewer, current)).statuses.find(
        (status) => status.id === current.status_id,
      )?.freezeRequirements;
      const { diff } = basicEdits(current, patch, frozen);
      if (diff.length) requireRight(acc, "edit");
      return { ticketId: current.id, ticketKey: current.key, diff };
    },
    /** Read-only creation validation shared with parent suggestions. */
    async creationType(viewer: UserRow, typeId: string, spaceId: string) {
      const type = await types.get(viewer, typeId);
      if (!(await schemes.forType(type, spaceId)).statuses.length)
        throw new AppError(409, "conflict", "The type has no statuses");
      return type;
    },
    async creationTemplate(viewer: UserRow, templateId: string, typeId: string) {
      const template = await types.template(viewer, templateId);
      if (template.typeId !== typeId)
        throw new AppError(400, "validation_failed", "The template belongs to another type");
      return template;
    },
    linkText,
    actorOf,
    byId,
    /** Тикет как строка БД, если зрителю открыто содержимое (для журнала и комментариев). */
    async row(viewer: UserRow, keyOrId: string) {
      return (await load(viewer, keyOrId)).row;
    },
    hydrate,
    async get(viewer: UserRow, keyOrId: string) {
      const ctx = await access.context(viewer);
      const { row, acc } = await load(viewer, keyOrId, ctx);
      return await hydrate(viewer, row, acc, ctx);
    },

    summaries,
    async absencePeople(viewer: UserRow) {
      return (await mapSeries(await absencePeople(db, viewer), async (id) => await personRef(id))).filter(
        (person) => person !== null,
      );
    },

    async list(
      viewer: UserRow,
      query: {
        spaceId: string;
        archived?: "exclude" | "include" | "only";
        sort?: "number" | "coverage" | "flow" | "tql";
        minCoverage?: number;
        /** Только эти тикеты (результат TQL из строки поиска, YT-15). */
        only?: ReadonlySet<string>;
      },
    ) {
      const space = await requireVisibleSpace(db, viewer, query.spaceId);
      // Архив скрыт из выборок по умолчанию (R-2.11).
      const archived =
        query.archived === "only"
          ? "t.archived_at IS NOT NULL"
          : query.archived === "include"
            ? "1 = 1"
            : "t.archived_at IS NULL";
      const only = query.only ? [...query.only] : null;
      const rows = (
        only
          ? only.length
            ? await db
                .prepare(
                  `SELECT t.* FROM tickets t JOIN ${jsonEach(db)}(?) j ON j.value = t.id
                   WHERE t.space_id = ? AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id) AND ${archived} ORDER BY ${query.sort === "tql" ? "j.key" : "t.number DESC"} LIMIT 2000`,
                )
                .all(JSON.stringify(only), space.id)
            : []
          : await db
              .prepare(
                `SELECT t.* FROM tickets t WHERE t.space_id = ? AND t.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_redirects r WHERE r.source_id = t.id) AND ${archived}
                   AND ${visibleSql(viewer, "t.is_test")}
                 ORDER BY t.number DESC LIMIT 2000`,
              )
              .all(space.id)
      ) as TicketRow[];
      const accs = await access.evaluateMany(
        viewer,
        rows.map((row) => row.id),
      );
      let result = await summaries(
        viewer,
        rows.filter((item) => (accs.get(item.id)?.level ?? "none") !== "none"),
        accs,
      );
      if (query.minCoverage !== undefined) {
        const min = query.minCoverage;
        result = result.filter((item) => item.coverage >= min);
      }
      if (query.sort === "coverage") result.sort((a, b) => b.coverage - a.coverage || b.key.localeCompare(a.key));
      if (query.sort === "flow") {
        // Порядок потока: по первому номеру, части сравниваются как числа (1.10 после 1.9).
        const parts = (item: TicketSummary) => (item.numbers[0] ?? "").split(".").map(Number);
        result.sort((a, b) => {
          const x = parts(a);
          const y = parts(b);
          for (let index = 0; index < Math.max(x.length, y.length); index += 1) {
            const diff = (x[index] ?? -1) - (y[index] ?? -1);
            if (diff) return diff;
          }
          return 0;
        });
      }
      return result;
    },

    /**
     * Создание по шаблону или одной строкой (название + тип). Начальный статус — первый в схеме.
     * С parentKey / childKey тикет сразу связывается: «+ ребёнок» и «+ родитель» (R-2.17).
     */
    async create(viewer: UserRow, input: TicketCreateInput, origin?: CreationOrigin, initialTeamId?: string) {
      // Reserve a turn before the first database read. Check access when that turn
      // starts so a queued insert does not reuse an earlier permission snapshot.
      const id = await ticketWrite(db, async () => {
        const ctx = await access.context(viewer);
        const space = await requireCreate(viewer, input.spaceId, ctx);
        const parent = input.parentKey ? await load(viewer, input.parentKey, ctx) : null;
        const child = input.childKey ? await load(viewer, input.childKey, ctx) : null;
        if (child) requireRight(child.acc, "move");
        return db.transaction(async () => {
          const { row: created, ticket } = await insertTicket(
            viewer,
            input,
            space.id,
            access.creationTeams(ctx, space.id),
            origin,
            initialTeamId,
          );
          const id = created.id;
          if (parent)
            await attach(viewer, parent.row, created, await tree.positionBefore(parent.row.id, input.beforeKey));
          const childWasRoot = child ? (await tree.parents(child.row.id)).length === 0 : false;
          if (child) await attach(viewer, created, child.row);
          // Номер в потоке: новый тикет встаёт на своё место, соседи после него сдвигаются (R-2.9).
          await numbering.renumber(
            {
              tickets: [created.id],
              // Appending does not shift any existing sibling or descendant.
              parents: parent && input.beforeKey ? [parent.row.id] : [],
              spaces: child && childWasRoot ? [child.row.space_id] : [],
            },
            { kind: "inserted", key: created.key },
          );
          await enforceWip(db, viewer, null, ticket, input.wipOverride?.reason, matchWipBoard);
          await rollups.recompute([created.id, ...(child ? [child.row.id] : [])]);
          await runAutomations(db, keyPrefix, id, "ticket_created", `${id}:created`, automationTickets);
          return id;
        })();
      });
      if (isAbsenceType(input.typeId)) await notifyAbsence(viewer, id, "absence_created");
      return await service.get(viewer, id);
    },

    update: (viewer: UserRow, key: string, patch: TicketPatch) => editing()(viewer, key, patch),

    /**
     * Массовая правка (R-3.1): всё или ничего, в одной транзакции; права и условия входа — как у одиночной.
     * Статус задаётся именем: у каждого типа своя схема. Повтор того же запроса ничего не меняет.
     */
    async bulk(viewer: UserRow, input: BulkEditInput): Promise<Ticket[]> {
      const keys = [...new Set(input.keys.map((key) => key.toUpperCase()))];
      const result: Ticket[] = [];
      await db.transaction(async () => {
        // Check the complete selection before writing. Even a one-item bulk request needs this right.
        const selection: TicketRow[] = [];
        const ctx = await access.context(viewer);
        for (const key of keys) {
          const { row, acc } = await load(viewer, key, ctx);
          requireRight(acc, "bulk");
          selection.push(row);
          if (input.versions) {
            const expected = input.versions[row.key];
            if (expected === undefined) {
              throw new AppError(400, "validation_failed", `Missing version for ${row.key}`, [
                { field: "versions", message: row.key },
              ]);
            }
            await checkVersion(viewer, row, expected);
          }
        }
        await lockVersions(viewer, selection);
        for (const key of keys) {
          let ticket = await service.get(viewer, key);
          if (input.status) {
            const target = (await schemeFor(viewer, await byId(ticket.id))).statuses.find(
              (status) => status.name.toLowerCase() === input.status?.toLowerCase(),
            );
            if (!target) {
              throw new AppError(422, "transition_blocked", `${ticket.key} has no status «${input.status}»`, [
                { field: "status", message: ticket.key },
              ]);
            }
            if (target.id !== ticket.statusId) {
              ticket = await service.transition(viewer, ticket.id, {
                version: ticket.version,
                statusId: target.id,
                ...(input.outcome ? { outcome: input.outcome } : {}),
              });
            }
          }
          if (input.priority || input.assigneeIds || input.watcherIds || input.values) {
            ticket = await service.update(viewer, ticket.id, {
              version: ticket.version,
              ...(input.priority ? { priority: input.priority } : {}),
              ...(input.values ? { values: input.values } : {}),
              ...(input.assigneeIds || input.watcherIds
                ? {
                    people: {
                      ...(input.assigneeIds ? { assigneeIds: input.assigneeIds } : {}),
                      ...(input.watcherIds ? { watcherIds: input.watcherIds } : {}),
                    },
                  }
                : {}),
            });
          }
          result.push(ticket);
        }
      })();
      return result;
    },

    /** «Назначить на себя»: добавляет себя к исполнителям, остальных не трогает. */
    async assignMe(viewer: UserRow, keyOrId: string, version: number) {
      const { row, acc } = await load(viewer, keyOrId);
      requireRight(acc, "assign");
      const current = await snapshot(row);
      const ids = current.people.assignees.map((person) => person.id);
      if (ids.includes(viewer.id)) {
        await checkVersion(viewer, row, version);
        return await service.get(viewer, row.id);
      }
      return await service.update(viewer, keyOrId, { version, people: { assigneeIds: [...ids, viewer.id] } });
    },

    async changeRequirements(
      viewer: UserRow,
      keyOrId: string,
      input: {
        version: number;
        description?: string;
        checklist?: ChecklistItem[];
        reason: string;
      },
    ) {
      const { row: current, acc } = await load(viewer, keyOrId);
      if (isAbsenceType(current.type_id))
        throw new AppError(422, "validation_failed", "Use the protected absence reason field");
      await checkVersion(viewer, current, input.version);
      requireRight(acc, "frozen");
      if (current.archived_at !== null) throw new AppError(409, "conflict", "Return the ticket from the archive first");
      const status = (await db
        .prepare("SELECT freeze_requirements FROM scheme_statuses WHERE id = ?")
        .get(current.status_id)) as { freeze_requirements: number } | undefined;
      if (!status?.freeze_requirements) throw new AppError(409, "conflict", "The requirements are no longer frozen");
      const reason = input.reason.trim();
      if (!reason || (input.description === undefined && input.checklist === undefined)) {
        throw new AppError(400, "validation_failed", "Provide changed requirements and a reason", [
          { field: "reason", message: "a reason and changed requirements are required" },
        ]);
      }
      const before = await snapshot(current);
      const checklist =
        input.checklist === undefined ? before.checklist : await cleanChecklist(current.id, input.checklist);
      let description = input.description ?? current.description;
      const sections = json<Record<string, string>>(current.description_sections, {});
      const values = json<Record<string, FieldValue>>(current.field_values, {});
      const masked = await access.maskedFields(acc.profiles);
      const editedValues: Record<string, FieldValue> = {};
      for (const [key, heading] of Object.entries(sections)) {
        if (masked.has(key))
          description = writeDescriptionSection(
            description,
            heading,
            readDescriptionSection(current.description, heading) ?? "",
          );
        else editedValues[key] = readDescriptionSection(description, heading) || null;
      }
      const checked = await types.checkValues(
        viewer,
        current.type_id,
        Object.fromEntries(Object.entries(editedValues).filter(([, value]) => value !== null)),
      );
      for (const [key, value] of Object.entries(editedValues)) {
        if (value === null) delete values[key];
        else values[key] = checked[key]!;
      }
      if (description === current.description && JSON.stringify(checklist) === JSON.stringify(before.checklist)) {
        throw new AppError(400, "validation_failed", "Change the description or acceptance criteria before saving");
      }
      await db.transaction(async () => {
        const now = Date.now();
        await writeVersion(
          viewer,
          current,
          [
            ["description", description],
            ...(Object.keys(sections).length ? [["field_values", JSON.stringify(values)] as [string, unknown]] : []),
            ["checklist", JSON.stringify(checklist)],
          ],
          now,
        );
        await history.record(
          current.id,
          actorOf(viewer, `requirements:${reason}`),
          await history.diff(before, await snapshot(await byId(current.id))),
          now,
        );
        await rollups.recompute([current.id]);
        await notifier(db).publish({
          kind: "requirements_changed",
          actorId: viewer.id,
          recipients: before.people.assignees.map((person) => person.id),
          entries: [{ ticketId: current.id, excerpt: reason }],
        });
      })();
      return await service.get(viewer, current.id);
    },

    /** Смена статуса по правилам схемы: порядок (если строгий), обязательное на входе, исход у завершённого. */
    transitionReadiness: (viewer: UserRow, key: string) => workflow().readiness(viewer, key),
    transition: (viewer: UserRow, key: string, input: TicketTransition) =>
      db.transaction(async () => {
        const { row, acc } = await load(viewer, key);
        requireRight(acc, "status");
        await checkVersion(viewer, row, input.version);
        await lockVersions(viewer, [row]);
        // Reuse ordinary editing validation, masks and granular rights. Any workflow,
        // QA or WIP rejection rolls back these edits and their journal entries.
        const edited =
          input.changes && Object.keys(input.changes).length
            ? await editing()(viewer, key, { ...input.changes, version: input.version })
            : null;
        return workflow().transition(viewer, key, { ...input, version: edited?.version ?? input.version });
      })(),
    assertRequirements: (target: WorkflowStatus, ticket: Ticket, viewer?: UserRow) =>
      assertTicketRequirements(db, access, target, ticket, viewer),
    cancel: (viewer: UserRow, key: string, input: { version: number; reason: string }) =>
      workflow().cancel(viewer, key, input),

    /** Архив — признак с причиной; статус сохраняется и возвращается с тикетом (R-2.11). */
    async archive(viewer: UserRow, keyOrId: string, input: { version: number; reason: ArchiveReason }) {
      const { row: current, acc } = await load(viewer, keyOrId);
      const denied = archiveDenied(acc);
      if (denied) throw forbidden(denied);
      await checkVersion(viewer, current, input.version);
      if (current.archived_at !== null) throw new AppError(409, "conflict", "The ticket is already archived");
      await bump(current, viewer, [
        ["archived_at", Date.now()],
        ["archive_reason", input.reason],
      ]);
      return await service.get(viewer, current.id);
    },

    async unarchive(viewer: UserRow, keyOrId: string, version: number) {
      const { row: current, acc } = await load(viewer, keyOrId);
      const denied = archiveDenied(acc);
      if (denied) throw forbidden(denied);
      await checkVersion(viewer, current, version);
      await bump(current, viewer, [
        ["archived_at", null],
        ["archive_reason", null],
      ]);
      return await service.get(viewer, current.id);
    },

    /**
     * Смена типа (R-2.7): статус переносится по имени, иначе по категории; если вариантов несколько —
     * спрашиваем (status_choice_required со списком). Значения полей, которых нет в новом типе, скрываются, но не стираются.
     */
    async changeType(viewer: UserRow, keyOrId: string, input: { version: number; typeId: string; statusId?: string }) {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "edit");
      await checkVersion(viewer, current, input.version);
      const type = await types.get(viewer, input.typeId);
      await assertTypeCreationEnabled(db, type.id);
      if (isAbsenceType(current.type_id) || isAbsenceType(type.id)) {
        throw new AppError(
          422,
          "validation_failed",
          "Create an absence using its own form instead of changing the ticket type",
        );
      }
      const from = (await schemeFor(viewer, current)).statuses.find((status) => status.id === current.status_id);
      const targetScheme = await schemes.forType(type, current.space_id);
      const target = targetScheme.statuses;
      let statusId = input.statusId;
      if (statusId && !target.some((status) => status.id === statusId)) {
        throw new AppError(400, "validation_failed", "The status is not in the new type's scheme", [
          { field: "statusId", message: "unknown status" },
        ]);
      }
      if (!statusId) {
        const mapping = from
          ? mapStatusOnTypeChange(from, target)
          : { kind: "ask" as const, candidates: target.map((s) => s.id) };
        if (mapping.kind === "ask") {
          throw new AppError(409, "status_choice_required", "Choose the status in the new type", undefined, {
            candidates: mapping.candidates,
          });
        }
        statusId = mapping.statusId;
      }
      const status = target.find((item) => item.id === statusId) as WorkflowStatus;
      const mappedSource = from ? mapStatusOnTypeChange(from, target) : null;
      if (
        targetScheme.strictOrder &&
        mappedSource &&
        mappedSource.kind !== "ask" &&
        mappedSource.statusId !== status.id &&
        !canTransition(targetScheme, mappedSource.statusId, status.id)
      )
        throw new AppError(422, "transition_blocked", "The destination scheme requires the next workflow step", [
          { field: "statusId", message: "strict order" },
        ]);
      const outcome =
        status.category === "done"
          ? current.outcome && status.outcomes.includes(current.outcome)
            ? current.outcome
            : (status.outcomes.find((item) => item !== CANCELLED_OUTCOME) ?? null)
          : null;
      if (status.category === "done" && !outcome)
        throw new AppError(422, "transition_blocked", "Use the separate action to close without completion", [
          { field: "outcome", message: "use the cancel action" },
        ]);
      const before = await snapshot(current);
      const preservesMappedStatus =
        mappedSource &&
        (mappedSource.kind === "ask"
          ? mappedSource.candidates.includes(status.id)
          : mappedSource.statusId === status.id);
      if (!preservesMappedStatus) {
        requireRight(acc, "status");
        // Validate both inherited sticky source rules and the destination workflow.
        const sourceConditions = await conditionalTarget(db, { ...status, requirements: [] }, before);
        await assertTicketRequirements(
          db,
          access,
          status,
          { ...before, typeId: type.id, statusId: status.id, outcome },
          viewer,
          { inherited: sourceConditions.requirements },
        );
      } else {
        const sourceConditions = await conditionalTarget(db, { ...status, requirements: [] }, before);
        if (sourceConditions.requirements.length)
          await assertTicketRequirements(
            db,
            access,
            { ...status, requirements: [] },
            { ...before, typeId: type.id, outcome },
            viewer,
            { inherited: sourceConditions.requirements },
          );
      }
      await bump(current, viewer, [
        ["type_id", type.id],
        ["status_id", status.id],
        ["outcome", outcome],
        ...(outcome !== CANCELLED_OUTCOME && current.cancel_reason !== null
          ? ([["cancel_reason", null]] as [string, unknown][])
          : []),
        ...(status.id !== current.status_id ? ([["status_changed_at", Date.now()]] as [string, unknown][]) : []),
      ]);
      return await service.get(viewer, current.id);
    },

    /**
     * Видимость (R-2.20): «открыт», «только заголовок», «скрыт» или наследовать (null).
     * Наследуется вниз по ветке; явная видимость потомка важнее наследуемой.
     */
    async setVisibility(viewer: UserRow, keyOrId: string, input: VisibilityInput) {
      const { row: current, acc } = await load(viewer, keyOrId);
      requireRight(acc, "visibility");
      await checkVersion(viewer, current, input.version);
      const allow = input.allow ?? [];
      for (const entry of allow) {
        const table = entry.kind === "person" ? "users" : entry.kind === "team" ? "feature_teams" : "guilds";
        if (!(await db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(entry.id))) {
          throw new AppError(400, "validation_failed", "Unknown person or group in the access list", [
            { field: "allow", message: `${entry.kind} ${entry.id} not found` },
          ]);
        }
      }
      const before = await visibilityOf(viewer, current, await access.context(viewer));
      await db.transaction(async () => {
        const now = Date.now();
        await writeVersion(viewer, current, [["visibility", input.visibility]], now);
        await db.prepare("DELETE FROM ticket_visibility_allow WHERE ticket_id = ?").run(current.id);
        const insert = db.prepare(
          `INSERT INTO ticket_visibility_allow (ticket_id, subject_kind, subject_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
        );
        if (input.visibility && input.visibility !== "open") {
          for (const entry of allow) await insert.run(current.id, entry.kind, entry.id);
        }
        await access.refreshRestrictions([current.id], tree.topo);
        const text = (visibility: Visibility | null, names: string[]) =>
          `${visibility ?? "inherit"}${names.length ? `: ${names.join(", ")}` : ""}`;
        const after = await visibilityOf(viewer, await byId(current.id), await access.context(viewer));
        await history.record(
          current.id,
          actorOf(viewer),
          [
            {
              field: "visibility",
              from: {
                raw: before.own,
                text: text(
                  before.own,
                  before.allow.map((entry) => entry.name),
                ),
              },
              to: {
                raw: input.visibility,
                text: text(
                  input.visibility,
                  after.allow.map((entry) => entry.name),
                ),
              },
            },
          ],
          now,
        );
        await access.log(viewer, "ticket.visibility", { key: current.key, visibility: input.visibility, allow });
      })();
      return await service.get(viewer, current.id);
    },
  };
  return service;
}

export type TicketService = ReturnType<typeof ticketService>;
