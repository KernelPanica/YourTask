import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import { matchingTicketIds, parentTextCandidates } from "../src/tickets/text-search.js";
const url = process.env.TEST_POSTGRES_URL;
test.skipIf(!url)("native substring search covers ticket keys, legacy numbers and live comments", async () => {
  const db = new PostgresSliceDatabase(url!);
  const id = randomUUID(),
    space = randomUUID(),
    status = randomUUID(),
    kind = randomUUID();
  const matches = (needle: string) => {
    const q = matchingTicketIds(true, needle);
    return (db.prepare(q.sql).all(...q.params) as { id: string }[]).some((row) => row.id === id);
  };
  try {
    db.query("BEGIN");
    db.prepare(
      "INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,description,legacy_number,created_at,updated_at,status_changed_at) VALUES(?,9,'PGR-9',?,?,?,'Ёлочка café','Literal %_! test','LEG-303',0,0,0)",
    ).run(id, space, kind, status);
    const c = randomUUID();
    db.prepare(
      "INSERT INTO ticket_comments(id,ticket_id,author_name,body,created_at) VALUES(?,?,'Fixture','Комментарий для поиска',0)",
    ).run(c, id);
    for (const term of ["елоч", "PGR-9", "G-303", "cafe", "%_!", "ментар"]) expect(matches(term), term).toBe(true);
    for (const term of ["not-found", "z_!"]) expect(matches(term)).toBe(false);
    db.prepare("UPDATE ticket_comments SET deleted_at=1 WHERE id=?").run(c);
    expect(matches("ментар")).toBe(false);
    const q = parentTextCandidates(true, ["елоч", "missing"], "t.is_test=0", space, 4);
    expect(db.prepare(q.sql).all(...q.params)).toHaveLength(1);
  } finally {
    db.query("ROLLBACK");
    await db.close();
  }
});
