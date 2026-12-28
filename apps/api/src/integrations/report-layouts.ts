import { randomUUID } from "node:crypto";
import { printTql, type TqlExpr } from "@yourtask/contracts";
import { accessService, forbidden } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { createdAsTest, visibleSql } from "../directory/common.js";
import { AppError } from "../errors.js";
import { activeSpaceSql } from "../spaces/lifecycle-state.js";
import type { TqlService } from "../tickets/tql-service.js";

const widgets = ["distribution", "statuses", "assignees", "flow"] as const;
export type LayoutInput = {
  action: "save" | "delete";
  id?: string;
  revision?: number;
  spaceId?: string | null;
  name?: string;
  query?: string;
  widgets?: string[];
};
export const layoutSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["save", "delete"] },
    id: { type: "string", minLength: 1, maxLength: 64 },
    revision: { type: "integer", minimum: 1 },
    name: { type: "string", minLength: 1, maxLength: 80 },
    query: { type: "string", maxLength: 4000 },
    spaceId: { type: ["string", "null"], minLength: 1, maxLength: 128 },
    widgets: {
      type: "array",
      minItems: 1,
      maxItems: widgets.length,
      uniqueItems: true,
      items: { type: "string", enum: widgets },
    },
  },
} as const;
interface Row {
  id: string;
  owner_id: string | null;
  name: string;
  space_id: string | null;
  dashboard_widgets: string;
  query: string;
  dashboard_revision: number;
}

function conflict(): never {
  throw new AppError(409, "conflict", "Reload this dashboard before applying the changes");
}
function invalid(): never {
  throw new AppError(400, "validation_failed", "Choose a name, a query and at least one widget");
}

/** Save definitions only. Every viewer re-runs TQL with their own field and ticket visibility. */
export function reportLayouts(db: Database, tql: TqlService) {
  const access = accessService(db);
  async function scope(viewer: UserRow) {
    const ctx = await access.context(viewer);
    const visible = await access.visibleSpaceIds(viewer, ctx);
    const all = (await db
      .prepare(
        `SELECT s.id,s.name FROM spaces s WHERE ${visibleSql(viewer, "s.is_test")} AND ${activeSpaceSql("s")} ORDER BY lower(s.name),s.id`,
      )
      .all()) as { id: string; name: string }[];
    const spaces = new Map<string, { name: string; publish: boolean; configure: boolean }>();
    for (const space of all) {
      if (visible !== "all" && !visible.has(space.id)) continue;
      const rights = await access.spaceRights(viewer, space.id, ctx);
      spaces.set(space.id, {
        name: space.name,
        publish: rights.has("boards_space"),
        configure: rights.has("configure"),
      });
    }
    const canEdit = (row: Row) => {
      if (!row.space_id) return row.owner_id === viewer.id;
      const info = spaces.get(row.space_id);
      return Boolean(info?.publish && (row.owner_id === viewer.id || info.configure));
    };
    return { spaces, canEdit };
  }
  async function list(viewer: UserRow) {
    const { spaces, canEdit } = await scope(viewer);
    const rows = (await db
      .prepare(
        `SELECT id,owner_id,name,space_id,dashboard_widgets,query,dashboard_revision FROM saved_filters
      WHERE dashboard_widgets IS NOT NULL AND ${visibleSql(viewer)}
      AND ((owner_id=? AND shared=0 AND space_id IS NULL) OR (shared=1 AND space_id IS NOT NULL)) ORDER BY shared,lower(name),id`,
      )
      .all(viewer.id)) as Row[];
    const items = rows
      .filter((row) => !row.space_id || spaces.has(row.space_id))
      .map((row) => ({
        id: row.id,
        name: row.name,
        query: row.query,
        spaceId: row.space_id,
        revision: row.dashboard_revision,
        widgets: JSON.parse(row.dashboard_widgets) as string[],
        canEdit: canEdit(row),
      }));
    return { items, spaces: [...spaces].map(([id, s]) => ({ id, name: s.name, canPublish: s.publish })) };
  }

  async function change(viewer: UserRow, input: LayoutInput) {
    return db
      .transaction(async () => {
        const { spaces, canEdit } = await scope(viewer);
        const spaceId = input.spaceId ?? null;
        const id = input.id ?? randomUUID();
        if (input.id) {
          const row = (await db
            .prepare(
              `SELECT * FROM saved_filters WHERE id=? AND dashboard_widgets IS NOT NULL AND ${visibleSql(viewer)}`,
            )
            .get(id)) as Row | undefined;
          if (!row || !canEdit(row)) throw new AppError(404, "not_found", "Dashboard not found");
          if (row.dashboard_revision !== input.revision) conflict();
          if (input.action === "delete") {
            const result = await db
              .prepare(
                "DELETE FROM saved_filters WHERE id=? AND dashboard_revision=? AND dashboard_widgets IS NOT NULL",
              )
              .run(id, input.revision);
            if (result.changes !== 1) conflict();
            await access.log(viewer, "dashboard.delete", { id, spaceId: row.space_id });
            return { id };
          }
          // Switching audiences always creates a copy. A personal save must never modify the shared layout.
          if (row.space_id !== spaceId) invalid();
        } else if (input.revision !== undefined || input.action === "delete") invalid();
        if (spaceId && !spaces.get(spaceId)?.publish) throw forbidden("boards_space");
        const name = input.name?.trim();
        if (!name || !input.widgets?.length || typeof input.query !== "string") invalid();
        const parsed = await tql.parse(input.query);
        if (spaceId) {
          const bound: TqlExpr = { kind: "cond", field: "space", op: "=", value: { kind: "string", text: spaceId } };
          // A shared definition never silently broadens to other projects. Keep sorting
          // and group the existing expression, including a top-level OR.
          const first = parsed.where?.kind === "and" ? parsed.where.items[0] : parsed.where;
          const alreadyBound =
            first?.kind === "cond" &&
            first.field === "space" &&
            first.op === "=" &&
            first.value?.kind === "string" &&
            first.value.text === spaceId;
          if (!alreadyBound)
            parsed.where = parsed.where
              ? { kind: "and", items: [bound, { kind: "group", item: parsed.where }] }
              : bound;
        }
        const query = printTql(parsed);
        if (query.length > 4000) invalid();
        const now = Date.now();
        if (input.id) {
          const updated = await db
            .prepare(
              `UPDATE saved_filters SET name=?,query=?,dashboard_widgets=?,updated_at=?,dashboard_revision=dashboard_revision+1
          WHERE id=? AND dashboard_widgets IS NOT NULL AND dashboard_revision=?`,
            )
            .run(name, query, JSON.stringify(input.widgets), now, id, input.revision);
          if (updated.changes !== 1) conflict();
        } else {
          await db
            .prepare(
              `INSERT INTO saved_filters(id,name,query,owner_id,space_id,shared,is_test,created_at,updated_at,dashboard_widgets)
          VALUES(?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              id,
              name,
              query,
              viewer.id,
              spaceId,
              Number(!!spaceId),
              createdAsTest(viewer),
              now,
              now,
              JSON.stringify(input.widgets),
            );
        }
        await access.log(viewer, input.id ? "dashboard.update" : "dashboard.create", { id, spaceId });
        return { id };
      })
      .immediate();
  }
  return { list, change };
}
