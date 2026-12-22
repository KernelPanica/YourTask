import type { accessService } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { canBeParent } from "../ticket-types/types.js";
import { isAbsenceType } from "./absence.js";
import type { historyService } from "./history.js";
import { type HistoryActor } from "./history.js";
import { notifyShared } from "./shared-meta.js";
import { type TicketRow } from "./ticket-row.js";
import type { treeStore } from "./tree.js";

/** Hierarchy invariants and paired journals; callers retain the surrounding mutation transaction. */
export function ticketHierarchyMutations(
  db: Database,
  access: ReturnType<typeof accessService>,
  tree: ReturnType<typeof treeStore>,
  history: ReturnType<typeof historyService>,
  actorOf: (viewer: UserRow, detail?: string | null) => HistoryActor,
) {
  const linkText = (item: Pick<TicketRow, "id" | "key" | "title">) => ({
    raw: item.id,
    text: `${item.key} ${item.title}`,
  });

  /**
   * Проверки связи parent → child: циклы и ограничители подчинения (R-2.8, R-2.7).
   * Связь между пространствами разрешена (R-2.17).
   */
  async function checkLink(parent: TicketRow, child: Pick<TicketRow, "id" | "key" | "type_id" | "space_id">) {
    if (isAbsenceType(parent.type_id) || isAbsenceType(child.type_id)) {
      throw new AppError(422, "validation_failed", "Absences are standalone tickets");
    }
    if (await tree.isAncestorOrSelf(child.id, parent.id)) {
      throw new AppError(
        422,
        "hierarchy_cycle",
        `${child.key} cannot become its own ancestor: ${parent.key} is already below it in the tree`,
        [{ field: "parentKey", message: "a cycle" }],
      );
    }
    const space = (await db
      .prepare("SELECT enforce_subordination AS e FROM spaces WHERE id = ?")
      .get(child.space_id)) as {
      e: number;
    };
    const allowed = (
      (await db
        .prepare("SELECT parent_type_id AS id FROM ticket_type_parents WHERE type_id = ?")
        .all(child.type_id)) as {
        id: string;
      }[]
    ).map((row) => row.id);
    if (!canBeParent(space.e === 1, allowed, parent.type_id)) {
      const names = db.prepare("SELECT name FROM ticket_types WHERE id = ?");
      const childType = ((await names.get(child.type_id)) as { name: string }).name;
      const parentType = ((await names.get(parent.type_id)) as { name: string }).name;
      throw new AppError(
        422,
        "subordination_violation",
        `In this space a «${childType}» cannot be placed under a «${parentType}»`,
        [{ field: "parentKey", message: "the type rules forbid it" }],
      );
    }
  }

  /** Связь в той же транзакции: замыкание, видимость ветки, история обеих сторон. Свёртку пересчитывает вызывающий. */
  async function attach(viewer: UserRow, parent: TicketRow, child: TicketRow, position?: number, detail?: string) {
    await checkLink(parent, child);
    await tree.link(parent.id, child.id, viewer.id, position);
    await access.refreshRestrictions([child.id], tree.topo);
    const now = Date.now();
    await history.record(
      child.id,
      actorOf(viewer, detail),
      [{ field: "parents", from: null, to: linkText(parent) }],
      now,
    );
    await history.record(
      parent.id,
      actorOf(viewer, detail),
      [{ field: "children", from: null, to: linkText(child) }],
      now,
    );
    if (detail !== "shared task part")
      await notifyShared(db, parent.id, "shared_child_added", viewer.id, { childId: child.id });
  }

  async function detach(viewer: UserRow, pairs: { parent: TicketRow; child: TicketRow }[], detail?: string) {
    await tree.unlink(pairs.map((pair) => ({ parentId: pair.parent.id, childId: pair.child.id })));
    await access.refreshRestrictions(
      pairs.map((pair) => pair.child.id),
      tree.topo,
    );
    const now = Date.now();
    for (const { parent, child } of pairs) {
      await history.record(
        child.id,
        actorOf(viewer, detail),
        [{ field: "parents", from: linkText(parent), to: null }],
        now,
      );
      await history.record(
        parent.id,
        actorOf(viewer, detail),
        [{ field: "children", from: linkText(child), to: null }],
        now,
      );
    }
  }

  return { linkText, checkLink, attach, detach };
}
