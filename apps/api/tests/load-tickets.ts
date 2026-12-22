import { randomUUID } from "node:crypto";
import type { Database } from "../src/db/index.js";

interface FixtureRow {
  statusId: string;
  title: string;
  fields: Record<string, unknown>;
  description?: string;
  priority?: string | undefined;
  createdAt?: number;
  updatedAt?: number;
  legacyNumber?: string | null;
  assignee?: string | undefined;
  parent?: string | undefined;
}

// Same synthetic tickets and database triggers as a row-at-a-time seed. Keep setup
// bounded on a real PostgreSQL server without extending the transaction timeout.
export async function insertLoadTickets(
  db: Database,
  spaceId: string,
  count: number,
  fixture: (index: number, id: string, now: number) => FixtureRow,
) {
  const start = ((await db.prepare("SELECT last_number AS n FROM ticket_counter WHERE id = 1").get()) as { n: number })
    .n;
  const now = Date.now();
  const batchSize = 500;
  async function insert(table: string, template: string, rows: unknown[][]) {
    if (!rows.length) return;
    const values = Array(rows.length).fill(template).join(",");
    await db.prepare("INSERT INTO " + table + " VALUES " + values).run(...rows.flat());
  }
  for (let offset = 0; offset < count; offset += batchSize) {
    const tickets: unknown[][] = [];
    const people: unknown[][] = [];
    const closure: unknown[][] = [];
    const parents: unknown[][] = [];
    const end = Math.min(offset + batchSize, count);
    for (let index = offset + 1; index <= end; index++) {
      const id = randomUUID();
      const number = start + index;
      const row = fixture(index, id, now);
      tickets.push([
        id,
        number,
        "AOS-" + number,
        spaceId,
        row.statusId,
        row.title,
        row.description ?? "",
        JSON.stringify(row.fields),
        row.priority ?? "normal",
        row.createdAt ?? now,
        row.updatedAt ?? now,
        now,
        index,
        row.legacyNumber ?? null,
      ]);
      closure.push([id, id]);
      if (row.assignee) people.push([id, row.assignee]);
      if (row.parent) parents.push([row.parent, id, index, now]);
    }
    await db.transaction(async () => {
      await insert(
        `tickets (id,number,key,space_id,type_id,status_id,title,description,checklist,field_values,
        priority,tags,is_test,created_by,updated_by,created_at,updated_at,status_changed_at,root_position,legacy_number)`,
        "(?,?,?,?, 'type-story',?,?,?,'[]',?,?,'[]',0,NULL,NULL,?,?,?,?,?)",
        tickets,
      );
      await insert("ticket_closure (ancestor_id,descendant_id,depth)", "(?,?,0)", closure);
      await insert("ticket_people (ticket_id,user_id,role,position)", "(?,?,'assignee',0)", people);
      await insert("ticket_parents (parent_id,child_id,position,created_by,created_at)", "(?,?,?,NULL,?)", parents);
      await db.prepare("UPDATE ticket_counter SET last_number = ? WHERE id = 1").run(start + end);
    })();
  }
  if (db.dialect === "postgres")
    await db.exec("ANALYZE tickets; ANALYZE ticket_closure; ANALYZE ticket_people; ANALYZE ticket_parents");
}
