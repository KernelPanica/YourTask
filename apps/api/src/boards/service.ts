import {
  BOARD_SORTS,
  CARD_DENSITIES,
  DEFAULT_BOARD_PREFS,
  UNMAPPED_ZONE,
  isBoardChip,
  isBoardLanes,
  starterZones,
  zoneStatusNames,
  zoneKeyResolver,
  type Board,
  type BoardOrderInput,
  type BoardChip,
  type BoardCreateTicketInput,
  type BoardFilter,
  type BoardInput,
  type BoardMoveInput,
  type BoardPatch,
  type BoardPrefs,
  type BoardSummary,
  type BoardView,
  type BoardZone,
  type BoardZoneInput,
  type Ticket,
  type TicketPatch,
  type TqlExpr,
  type TqlQuery,
  type TqlValue,
} from "@yourtask/contracts";
import { randomUUID } from "node:crypto";
import type { ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { searchQueue } from "../tickets/search-queue.js";
import { filterSeries, forEachSeries, mapSeries } from "../db/series.js";
import { createdAsTest, visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { schemeService } from "../ticket-types/schemes.js";
import { ticketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";
import { workload } from "../wip/service.js";
import { boardCards } from "./cards.js";
import { teamBoardQuery } from "./default-query.js";
import { filterForLane, laneMismatch, lanePatch, matchesLane } from "./lane-creation.js";
import { priorityFromQuery } from "../tickets/tql-compiler.js";
import { MINE_QUERY, type BoardRow } from "./model.js";
import { boardRanks } from "./ranks.js";
import { bindBoardZones, copyBoardZones, normalizeBoardZones, type TemplateStatus } from "./zones.js";
export { CARD_LIMIT, MINE_QUERY } from "./model.js";

/**
 * Доски (R-2.18) и зоны (R-2.19), docs/adr/0022.
 * Доска хранит только фильтр, раскладку, дерево зон и ручной порядок; карточки — выборка TQL с правами зрителя.
 */
const notFound = () => new AppError(404, "not_found", "Board not found");

export function boardService(db: Database, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  const schemes = schemeService(db);
  const { access } = tickets;

  const rowById = async (id: string) =>
    (await db.prepare("SELECT * FROM boards WHERE id = ?").get(id)) as BoardRow | undefined;

  async function space(viewer: UserRow, spaceId: string, ctx?: ViewerContext) {
    try {
      await requireVisibleSpace(db, viewer, spaceId, ctx);
      return (await db.prepare("SELECT id, name, slug FROM spaces WHERE id = ?").get(spaceId)) as {
        id: string;
        name: string;
        slug: string;
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404 && error.code === "not_found") return null;
      throw error;
    }
  }

  /** Личная — только владельцу; доска пространства — всем, кто видит пространство (R-2.20). */
  async function visible(viewer: UserRow, row: BoardRow, ctx?: ViewerContext) {
    if (row.is_test && !viewer.isTest) return false;
    return row.owner_id
      ? row.owner_id === viewer.id
      : Boolean(row.space_id && (await space(viewer, row.space_id, ctx)));
  }

  async function canEdit(viewer: UserRow, row: BoardRow, ctx?: ViewerContext) {
    if (row.owner_id) return row.owner_id === viewer.id;
    return Boolean(row.space_id && (await access.spaceRights(viewer, row.space_id, ctx)).has("boards_space"));
  }

  async function load(viewer: UserRow, id: string, ctx?: ViewerContext) {
    return visibleBoard(viewer, await rowById(id), ctx);
  }

  async function visibleBoard(viewer: UserRow, row: BoardRow | undefined, ctx?: ViewerContext) {
    if (!row || !(await visible(viewer, row, ctx))) throw notFound();
    const teamTemplate = await db
      .prepare(
        "SELECT 1 FROM board_template_instances i JOIN board_templates t ON t.id = i.template_id WHERE i.board_id = ? AND t.parameter_kind = 'team'",
      )
      .get(row.id);
    if (teamTemplate) row.query = teamBoardQuery(await tql.parse(row.query));
    return row;
  }

  async function requireEdit(viewer: UserRow, row: BoardRow) {
    if (!(await canEdit(viewer, row))) {
      throw new AppError(
        403,
        "forbidden",
        row.owner_id
          ? "Only the owner changes a personal board"
          : "Changing a space board needs the «Configure space boards» right",
      );
    }
  }

  async function summary(viewer: UserRow, row: BoardRow, ctx?: ViewerContext): Promise<BoardSummary> {
    const where = row.space_id ? await space(viewer, row.space_id, ctx) : null;
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      owner: where
        ? { kind: "space", spaceId: where.id, spaceName: where.name, spaceSlug: where.slug }
        : { kind: "person", userId: row.owner_id ?? "" },
      query: row.query,
      canEdit: await canEdit(viewer, row, ctx),
    };
  }

  async function toBoard(viewer: UserRow, row: BoardRow, ctx?: ViewerContext): Promise<Board> {
    return {
      ...(await summary(viewer, row, ctx)),
      lanes: row.lanes,
      sort: row.sort,
      doneDays: row.done_days,
      chips: JSON.parse(row.chips) as BoardChip[],
      tqlLanes: JSON.parse(row.tql_lanes) as BoardFilter[],
      tqlChips: JSON.parse(row.tql_chips) as BoardFilter[],
      zones: JSON.parse(row.zones) as BoardZone[],
    };
  }

  /** Тот же разборщик, что у поиска: сломанный запрос не сохраняется (400 tql_invalid с местом ошибки). */
  const canonical = async (query: string) => {
    await tql.parse(query);
    return query.trim();
  };

  async function validateOptions(input: BoardPatch) {
    const errors: { field: string; message: string }[] = [];
    if (input.lanes !== undefined && !isBoardLanes(input.lanes)) errors.push({ field: "lanes", message: "?" });
    if (input.sort !== undefined && !BOARD_SORTS.includes(input.sort)) errors.push({ field: "sort", message: "?" });
    if (input.chips?.some((chip) => !isBoardChip(chip))) errors.push({ field: "chips", message: "?" });
    for (const [field, list] of [
      ["tqlLanes", input.tqlLanes],
      ["tqlChips", input.tqlChips],
    ] as const) {
      if (!list) continue;
      if (new Set(list.map((item) => item.id)).size !== list.length) errors.push({ field, message: "ids repeat" });
      await forEachSeries(list, async (item, index) => {
        if (!item.name.trim()) errors.push({ field: `${field}.${index}.name`, message: "required" });
        // Сломанный запрос дорожки или чипа не сохраняется: 400 tql_invalid с местом ошибки.
        await tql.parse(item.query);
      });
    }
    if (input.doneDays !== undefined && !(Number.isInteger(input.doneDays) && input.doneDays >= 0)) {
      errors.push({ field: "doneDays", message: "0 or more days" });
    }
    if (errors.length) throw new AppError(400, "validation_failed", undefined, errors);
  }

  /** Стартовая личная доска «Мои задачи» (R-2.18): есть у каждого, создаётся при первом обращении. */
  async function ensureMine(viewer: UserRow) {
    if (await db.prepare("SELECT id FROM boards WHERE kind='mine' AND owner_id=?").get(viewer.id)) return;
    const initial = bindBoardZones(starterZones(), await schemes.zoneStatuses(viewer, null), true);
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO boards (id, name, kind, owner_id, query, lanes, sort, done_days, chips, zones, is_test, created_by, created_at, updated_at)
       VALUES (?, 'Мои задачи', 'mine', ?, ?, 'none', 'manual', 14, '["type"]', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(randomUUID(), viewer.id, MINE_QUERY, JSON.stringify(initial), createdAsTest(viewer), viewer.id, now, now);
  }

  async function prefsOf(boardId: string, userId: string): Promise<BoardPrefs> {
    const row = (await db
      .prepare("SELECT prefs FROM board_prefs WHERE board_id = ? AND user_id = ?")
      .get(boardId, userId)) as { prefs: string } | undefined;
    const prefs = { ...DEFAULT_BOARD_PREFS, ...(row ? (JSON.parse(row.prefs) as Partial<BoardPrefs>) : {}) };
    return { ...prefs, expanded: [...new Set(prefs.expanded ?? [])].slice(0, 200) };
  }

  /** Значение условия как текст: «Frogs», "ГД", me(). */
  const valueText = (value: TqlValue | undefined) =>
    !value
      ? ""
      : value.kind === "number"
        ? String(value.value)
        : value.kind === "call"
          ? `${value.name}()`
          : value.text;

  /** Условия «поле = значение» верхнего уровня (первая ветка OR): из них новая карточка берёт команду, стрим, исполнителя. */
  function equalities(where: TqlExpr | null): { field: string; value: string }[] {
    if (!where) return [];
    if (where.kind === "cond" && (where.op === "=" || where.op === "in")) {
      const value = where.op === "in" ? where.values?.[0] : where.value;
      return [{ field: where.field.toLowerCase(), value: valueText(value) }];
    }
    if (where.kind === "and") return where.items.flatMap(equalities);
    if (where.kind === "or") return equalities(where.items[0] ?? null);
    if (where.kind === "group") return equalities(where.item);
    return [];
  }

  const groupId = async (table: "feature_teams" | "guilds", value: string) =>
    (
      (await db
        .prepare(`SELECT id FROM ${table} WHERE id = ? OR lower(key) = lower(?) OR lower(name) = lower(?) LIMIT 1`)
        .get(value, value, value)) as { id: string } | undefined
    )?.id;

  const cards = boardCards(db, tickets, tql, schemes);
  // Only two simultaneous 500-card projections per slot. Each viewer
  // still gets their own board, access checks, preferences and workload.
  const schedule = searchQueue(db, 2);
  const { orderMembers, writeRanks, checkAnchorOrder } = boardRanks(db, tickets, tql);

  const service = {
    async list(viewer: UserRow): Promise<BoardSummary[]> {
      const ctx = await access.context(viewer);
      if (!(await access.hasWorkspaceAccess(viewer, ctx))) return [];
      await ensureMine(viewer);
      const rows = (await db
        .prepare(
          `SELECT * FROM boards WHERE (owner_id = ? OR space_id IS NOT NULL) AND ${visibleSql(viewer)}
           ORDER BY kind = 'mine' DESC, lower(name)`,
        )
        .all(viewer.id)) as BoardRow[];
      return await mapSeries(
        await filterSeries(rows, async (row) => await visible(viewer, row, ctx)),
        async (row) => await summary(viewer, row, ctx),
      );
    },

    async get(viewer: UserRow, id: string): Promise<Board> {
      const ctx = await access.context(viewer);
      return toBoard(viewer, await load(viewer, id, ctx), ctx);
    },

    /** refine — уточнение фильтра из адреса (?q=): та же проверка запроса, права — как у доски. */
    async view(
      viewer: UserRow,
      id: string,
      refine?: string,
      sprintId?: string,
    ): Promise<BoardView & { overflow: number }> {
      const started = performance.now();
      // Only the cheap lookup precedes admission. Resolve access when the scan starts.
      const board = await rowById(id);
      return schedule(JSON.stringify([id, refine, sprintId]), async (batch) => {
        const ctx = await access.context(viewer);
        const row = await visibleBoard(viewer, board, ctx);
        const extra = refine?.trim() ? (await tql.parse(refine)).where : null;
        const result = await cards(viewer, row, ctx, extra, batch);
        if (sprintId) {
          const sprint = (await db
            .prepare(
              sprintId === "active"
                ? "SELECT id, state FROM board_sprints WHERE board_id = ? AND state = 'active'"
                : "SELECT id, state FROM board_sprints WHERE board_id = ? AND id = ?",
            )
            .get(...(sprintId === "active" ? [id] : [id, sprintId]))) as { id: string; state: string } | undefined;
          if (!sprint && sprintId !== "active") throw new AppError(404, "not_found", "Sprint not found");
          const members = sprint
            ? ((await db
                .prepare(
                  sprint.state === "closed"
                    ? "SELECT ticket_id AS id FROM sprint_closing_tickets WHERE sprint_id = ?"
                    : "SELECT ticket_id AS id FROM sprint_tickets WHERE sprint_id = ?",
                )
                .all(sprint.id)) as { id: string }[])
            : [];
          const ids = new Set(members.map((t) => t.id));
          result.cards = result.cards.filter((card) => ids.has(card.id));
        }
        const boardView = await toBoard(viewer, row, ctx);
        const resolveKey = zoneKeyResolver(boardView.zones);
        for (const card of result.cards) card.columnKey = resolveKey(card.statusId, card.statusName, card.typeId);
        for (const [scheme, statuses] of Object.entries(result.schemes))
          for (const status of statuses) status.columnKey = resolveKey(status.id, status.name, scheme.split(":")[0]);
        return {
          board: boardView,
          // Personal boards can span spaces and do not show member workload.
          wip: row.space_id
            ? await workload(db, viewer, row.space_id, ctx)
            : { panel: [], banner: [], selfOverloaded: false, teams: [], teamShare: 0, blocked: false },
          prefs: await prefsOf(row.id, viewer.id),
          cards: result.cards,
          schemes: result.schemes,
          hiddenDone: result.hiddenDone,
          overflow: result.overflow,
          dimensions: result.dimensions,
          laneHits: result.laneHits,
          chipHits: result.chipHits,
          refine: extra ? (refine?.trim() ?? null) : null,
          tookMs: Math.round(performance.now() - started),
        };
      });
    },

    async create(
      viewer: UserRow,
      input: BoardInput,
      template?: { spaceId: string; zones: BoardZone[]; statuses?: TemplateStatus[] },
    ): Promise<Board> {
      await validateOptions(input);
      const name = input.name.trim();
      if (!name) throw new AppError(400, "validation_failed", undefined, [{ field: "name", message: "required" }]);
      if (input.spaceId) {
        await requireVisibleSpace(db, viewer, input.spaceId);
        if (!(await access.spaceRights(viewer, input.spaceId)).has("boards_space")) {
          throw new AppError(403, "forbidden", "Creating a space board needs the «Configure space boards» right");
        }
      }
      const catalog = await schemes.zoneStatuses(viewer, input.spaceId ?? null);
      const zones = template
        ? copyBoardZones(
            normalizeBoardZones(template.zones),
            template.spaceId === input.spaceId
              ? catalog
              : template.statuses && input.spaceId
                ? []
                : await schemes.zoneStatuses(viewer, template.spaceId),
            catalog,
            !input.spaceId,
            template.statuses,
          )
        : bindBoardZones(starterZones(), catalog, !input.spaceId);
      const id = randomUUID();
      const now = Date.now();
      await db
        .prepare(
          `INSERT INTO boards (id, name, kind, space_id, owner_id, query, lanes, sort, done_days, chips, tql_lanes, tql_chips, zones, is_test, created_by, created_at, updated_at)
         VALUES (?, ?, 'custom', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          name,
          input.spaceId ?? null,
          input.spaceId ? null : viewer.id,
          teamBoardQuery(
            await tql.parse(await canonical(!input.spaceId && !input.query.trim() ? "assignee = me()" : input.query)),
          ),
          input.lanes ?? "none",
          input.sort ?? "manual",
          input.doneDays ?? 14,
          JSON.stringify(input.chips ?? ["type"]),
          JSON.stringify(input.tqlLanes ?? []),
          JSON.stringify(input.tqlChips ?? []),
          JSON.stringify(zones),
          createdAsTest(viewer),
          viewer.id,
          now,
          now,
        );
      return await service.get(viewer, id);
    },

    async update(viewer: UserRow, id: string, patch: BoardPatch): Promise<Board> {
      const row = await load(viewer, id);
      await requireEdit(viewer, row);
      await validateOptions(patch);
      const sets: [string, unknown][] = [];
      if (patch.name !== undefined) {
        if (!patch.name.trim()) {
          throw new AppError(400, "validation_failed", undefined, [{ field: "name", message: "required" }]);
        }
        sets.push(["name", patch.name.trim()]);
      }
      if (patch.query !== undefined) sets.push(["query", await canonical(patch.query)]);
      if (patch.lanes !== undefined) sets.push(["lanes", patch.lanes]);
      if (patch.sort !== undefined) sets.push(["sort", patch.sort]);
      if (patch.doneDays !== undefined) sets.push(["done_days", patch.doneDays]);
      if (patch.chips !== undefined) sets.push(["chips", JSON.stringify(patch.chips)]);
      if (patch.tqlLanes !== undefined) sets.push(["tql_lanes", JSON.stringify(patch.tqlLanes)]);
      if (patch.tqlChips !== undefined) sets.push(["tql_chips", JSON.stringify(patch.tqlChips)]);
      sets.push(["updated_at", Date.now()]);
      await db
        .prepare(`UPDATE boards SET ${sets.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`)
        .run(...sets.map(([, value]) => value), id);
      return await service.get(viewer, id);
    },

    /** Владелец доски перестраивает дерево зон у себя (R-2.19): любая глубина, без циклов, статус — в одной зоне. */
    async setZones(viewer: UserRow, id: string, input: BoardZoneInput[]): Promise<Board> {
      const row = await load(viewer, id);
      await requireEdit(viewer, row);
      const stored = JSON.parse(row.zones) as BoardZone[];
      const previous = new Map(stored.flatMap((zone) => (zone.bindings ?? []).map((b) => [b.label, b] as const)));
      const draft = normalizeBoardZones(input);
      const selected = new Set(draft.flatMap((zone) => (zone.bindings ?? []).flatMap((b) => b.ids)));
      // Older editors submit only names. Keep their bindings unless an explicit split/merge moved the IDs.
      for (const zone of draft) {
        const bindings = zone.bindings ?? [];
        for (const label of zone.statuses) {
          if (bindings.some((b) => b.label === label)) continue;
          const old = previous.get(label);
          if (old && !old.ids.some((id) => selected.has(id))) bindings.push(old);
        }
        zone.bindings = bindings;
      }
      const zones = bindBoardZones(
        draft,
        await schemes.zoneStatuses(viewer, row.space_id),
        row.space_id === null,
        stored,
      );
      await db
        .prepare("UPDATE boards SET zones = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(zones), Date.now(), id);
      return await service.get(viewer, id);
    },

    async remove(viewer: UserRow, id: string) {
      const row = await load(viewer, id);
      await requireEdit(viewer, row);
      if (row.kind === "mine") throw new AppError(409, "conflict", "«My tasks» is everyone's starting board");
      if (await db.prepare("SELECT id FROM board_filter_catalog WHERE origin_board_id = ? LIMIT 1").get(id))
        throw new AppError(
          409,
          "conflict",
          "This board owns shared catalog filters; preserve or remove those filters before deleting it",
        );
      await db.prepare("DELETE FROM boards WHERE id = ?").run(id);
    },

    async setPrefs(viewer: UserRow, id: string, prefs: BoardPrefs): Promise<BoardPrefs> {
      const row = await load(viewer, id);
      const clean: BoardPrefs = {
        detail: prefs.detail,
        collapsed: [...new Set(prefs.collapsed)].slice(0, 200),
        expanded: [...new Set(prefs.expanded ?? [])].slice(0, 200),
        hiddenLevels: [...new Set(prefs.hiddenLevels)].slice(0, 10),
        density: CARD_DENSITIES.includes(prefs.density) ? prefs.density : "normal",
        chipsOff: [...new Set(prefs.chipsOff)].slice(0, 500),
        lanes: prefs.lanes,
        lanesCollapsed: [...new Set(prefs.lanesCollapsed)].slice(0, 500),
        tqlOn: [...new Set(prefs.tqlOn ?? [])].slice(0, 50),
        bugsSeparate: Boolean(prefs.bugsSeparate),
        hideEmptyColumns: Boolean(prefs.hideEmptyColumns),
      };
      await db
        .prepare(
          `INSERT INTO board_prefs (board_id, user_id, prefs, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (board_id, user_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at`,
        )
        .run(row.id, viewer.id, JSON.stringify(clean), Date.now());
      return clean;
    },

    /**
     * Карточку бросили в зону (R-2.19): статус выбирается из статусов зоны, доступных её типу.
     * Нет таких — 422 zone_not_for_type с причиной; несколько и не выбран — 409 status_choice_required с вариантами.
     */
    async move(viewer: UserRow, id: string, input: BoardMoveInput): Promise<{ ticket: Ticket }> {
      return await db.transaction(async () => {
        const row = await load(viewer, id);
        const board = await toBoard(viewer, row);
        const { row: current, acc } = await tickets.load(viewer, input.key);
        await orderMembers(viewer, row, [current.key], false);
        await tickets.checkVersion(viewer, current, input.version);
        if (current.archived_at !== null)
          throw new AppError(409, "conflict", "Return the ticket from the archive first");
        const order =
          input.order?.length && board.sort === "manual" ? await orderMembers(viewer, row, input.order, false) : [];
        if (order.length && !order.includes(current.id)) {
          throw new AppError(400, "validation_failed", "The card order must include the moved ticket");
        }
        tickets.requireRight(acc, "status");
        await checkAnchorOrder(row.id, order, current.id);
        // Unmapped is not a status destination, but its existing cards still support manual ordering.
        const currentStatus = (await db
          .prepare("SELECT name FROM scheme_statuses WHERE id = ?")
          .get(current.status_id)) as {
          name: string;
        };
        if (
          input.zoneId === UNMAPPED_ZONE &&
          order.length &&
          (!input.statusId || input.statusId === current.status_id) &&
          !board.zones.some((item) =>
            item.statuses.includes(
              zoneKeyResolver(board.zones)(current.status_id, currentStatus.name, current.type_id),
            ),
          )
        ) {
          await tickets.writeVersion(viewer, current, []);
          await writeRanks(row.id, order);
          return { ticket: await tickets.get(viewer, current.id) };
        }
        const zone = board.zones.find((item) => item.id === input.zoneId);
        if (!zone) {
          throw new AppError(
            422,
            "zone_not_for_type",
            "Tickets are moved into zones; «Not mapped» only collects strays",
          );
        }
        const names = new Set(zoneStatusNames(board.zones, zone.id));
        const scheme = await schemes.get(viewer, current.type_id, current.space_id);
        const columnKey = zoneKeyResolver(board.zones);
        const options = scheme.statuses.filter((status) =>
          names.has(columnKey(status.id, status.name, current.type_id)),
        );
        const typeName = (
          (await db.prepare("SELECT name FROM ticket_types WHERE id = ?").get(current.type_id)) as { name: string }
        ).name;
        if (!options.length) {
          throw new AppError(
            422,
            "zone_not_for_type",
            `«${typeName}» has no status in the zone «${zone.name}»: its scheme passes this zone by`,
            undefined,
            { zone: zone.name, ticketType: typeName, zoneStatuses: [...names] },
          );
        }
        let target = input.statusId ? options.find((status) => status.id === input.statusId) : undefined;
        if (input.statusId && !target) {
          throw new AppError(
            422,
            "zone_not_for_type",
            `This status is not in the zone «${zone.name}» for «${typeName}»`,
          );
        }
        if (!target) {
          const here = options.find((status) => status.id === current.status_id);
          if (options.length === 1) target = options[0];
          else if (here) target = here;
          else {
            throw new AppError(409, "status_choice_required", `Choose the status in «${zone.name}»`, undefined, {
              candidates: options.map((status) => ({ id: status.id, name: status.name, waiting: status.waiting })),
            });
          }
        }
        const chosen = target as (typeof options)[number];
        if (chosen.id === current.status_id && order.length) {
          await tickets.writeVersion(viewer, current, []);
        }
        const ticket =
          chosen.id === current.status_id
            ? await tickets.get(viewer, current.id)
            : await tickets.transition(viewer, current.id, {
                version: input.version,
                statusId: chosen.id,
                ...(input.changes ? { changes: input.changes } : {}),
                ...(input.outcome ? { outcome: input.outcome } : {}),
                ...(input.wipOverride ? { wipOverride: input.wipOverride } : {}),
              });
        await writeRanks(row.id, order);
        return { ticket };
      })();
    },

    /** Ручной порядок без смены статуса. */
    async reorder(viewer: UserRow, id: string, order: string[], expected?: BoardOrderInput["expected"]) {
      await db.transaction(async () => {
        const row = await load(viewer, id);
        if (row.sort !== "manual") {
          throw new AppError(409, "conflict", "Turn on manual order for the board first");
        }
        await writeRanks(row.id, await orderMembers(viewer, row, order, true, expected));
      })();
    },

    /**
     * Создание на доске атомарно применяет её начальные значения и проверяет фильтр:
     * успешный ответ означает, что зритель увидит карточку на исходной доске.
     */
    async createTicket(
      viewer: UserRow,
      id: string,
      input: BoardCreateTicketInput,
    ): Promise<{ ticket: Ticket; onBoard: boolean }> {
      const row = await load(viewer, id);
      if (row.space_id && input.spaceId && input.spaceId !== row.space_id) {
        throw new AppError(400, "validation_failed", "Create this ticket in the board's space", [
          { field: "spaceId", message: "must match the board's space" },
        ]);
      }
      const spaceId = row.space_id ?? input.spaceId;
      if (!spaceId) {
        throw new AppError(400, "validation_failed", "Choose the space for the new ticket", [
          { field: "spaceId", message: "required" },
        ]);
      }
      return await db.transaction(async () => {
        const query = await tql.parse(row.query);
        const lane = input.lane;
        const filters = JSON.parse(row.tql_lanes) as BoardFilter[];
        const pinned = filterForLane(lane, filters);
        const laneConditions = pinned ? equalities((await tql.parse(pinned.query)).where) : [];
        const conditions = [...equalities(query.where), ...laneConditions];
        if (lane?.mode === "parent" && lane.value !== (input.parentKey ?? null)) laneMismatch();
        if (lane?.mode === "team" && lane.value !== (input.teamId ?? null)) laneMismatch();
        const teamIds = new Set(
          await mapSeries(
            conditions.filter(({ field }) => field === "team"),
            async ({ value }) => await groupId("feature_teams", value),
          ),
        );
        const teamId = input.teamId ?? (teamIds.size === 1 ? [...teamIds][0] : undefined);
        // A member can create directly in their team. Applying the team after insert
        // would require edit rights on the ticket while it is still outside the team.
        const belongsToTeam =
          teamId &&
          (await db
            .prepare(
              `SELECT 1 FROM feature_teams t WHERE t.id = ? AND ${visibleSql(viewer, "t.is_test")}
           AND (t.pm_id = ? OR EXISTS (
             SELECT 1 FROM feature_team_members m WHERE m.team_id = t.id AND m.user_id = ?
           ))`,
            )
            .get(teamId, viewer.id, viewer.id));
        const initialTeamId = belongsToTeam ? teamId : undefined;
        let ticket = await tickets.create(
          viewer,
          {
            spaceId,
            typeId: input.typeId,
            title: input.title,
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
            ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
            ...(input.templateId ? { templateId: input.templateId } : {}),
            ...(input.parentKey ? { parentKey: input.parentKey } : {}),
          },
          undefined,
          initialTeamId,
        );
        if (input.teamId !== undefined && ticket.values.team !== input.teamId) {
          ticket = await tickets.update(viewer, ticket.key, {
            version: ticket.version,
            values: { team: input.teamId },
          });
        }
        const apply = async (patch: Omit<TicketPatch, "version">) => {
          try {
            ticket = await tickets.update(viewer, ticket.key, { version: ticket.version, ...patch });
          } catch (error) {
            if (!(error instanceof AppError)) throw error;
          }
        };
        for (const { field, value } of conditions) {
          if (field === "team" && input.teamId !== undefined) continue;
          if (field === "team" || field === "involvedteams") {
            const team = await groupId("feature_teams", value);
            if (team && (field !== "team" || team !== initialTeamId)) {
              await apply({
                values:
                  field === "team"
                    ? { team }
                    : {
                        involvedTeams: [
                          ...new Set([
                            ...(Array.isArray(ticket.values.involvedTeams) ? ticket.values.involvedTeams : []),
                            team,
                          ]),
                        ],
                      },
              });
            }
          } else if (field === "stream") {
            const guild = await groupId("guilds", value);
            if (guild) {
              await apply({
                values: {
                  stream: [...new Set([...(Array.isArray(ticket.values.stream) ? ticket.values.stream : []), guild])],
                },
              });
            }
          } else if (field === "assignee" && value === "me()") {
            await apply({ people: { assigneeIds: [viewer.id] } });
          }
        }
        for (const { field, value } of laneConditions) {
          if (field === "priority") {
            const priority = priorityFromQuery(value);
            if (priority && ticket.priority !== priority) await apply({ priority });
          }
          if (field === "tag" || field === "tags") await apply({ tags: [...new Set([...ticket.tags, value])] });
        }
        if (lane) {
          const patch = await lanePatch(db, ticket, lane);
          if (patch) ticket = await tickets.update(viewer, ticket.key, { version: ticket.version, ...patch });
        }
        if (input.zoneId) {
          const board = await toBoard(viewer, row);
          const zone = board.zones.find((item) => item.id === input.zoneId);
          const currentStatus = (await schemes.get(viewer, ticket.typeId, ticket.spaceId)).statuses.find(
            (status) => status.id === ticket.statusId,
          );
          const alreadyInColumn = Boolean(
            zone &&
              input.statusId === ticket.statusId &&
              currentStatus &&
              zoneStatusNames(board.zones, zone.id).includes(
                zoneKeyResolver(board.zones)(currentStatus.id, currentStatus.name, ticket.typeId),
              ),
          );
          // Creating in the initial status only needs create permission.
          if (!alreadyInColumn) {
            ticket = (
              await service.move(viewer, id, {
                key: ticket.key,
                version: ticket.version,
                zoneId: input.zoneId,
                ...(input.statusId ? { statusId: input.statusId } : {}),
                ...(input.outcome ? { outcome: input.outcome } : {}),
              })
            ).ticket;
          }
        } else if (input.statusId || input.outcome) {
          throw new AppError(400, "validation_failed", "Choose the board column for the new ticket");
        }
        if (input.teamId !== undefined && ticket.values.team !== input.teamId) {
          throw new AppError(422, "validation_failed", "The selected primary feature team was not saved", [
            { field: "teamId", message: "must match the selected primary feature team" },
          ]);
        }
        const probe: TqlQuery = {
          where: {
            kind: "and",
            items: [
              { kind: "cond", field: "key", op: "=", value: { kind: "word", text: ticket.key } },
              ...(query.where ? [query.where] : []),
            ],
          },
          orderBy: [],
        };
        const membership = await tql.match(viewer, probe, {});
        if (!membership.ids.includes(ticket.id) || membership.accs.get(ticket.id)?.level !== "full") {
          throw new AppError(
            422,
            "board_create_filter_mismatch",
            "The new ticket cannot match this board's filter with the selected type, space and status",
            [{ field: "boardId", message: "Choose values that satisfy the board's filter" }],
          );
        }
        if (lane) {
          const hits = filters.length
            ? await tql.matchCandidates(
                viewer,
                filters.map((f) => f.query),
                [ticket.id],
                await access.context(viewer),
                membership.accs,
              )
            : [];
          const first = filters.find((_, i) => hits[i]?.includes(ticket.id));
          if (!matchesLane(ticket, lane, first?.id)) laneMismatch();
        }
        return { ticket, onBoard: true };
      })();
    },
  };
  return service;
}

export type BoardService = ReturnType<typeof boardService>;
