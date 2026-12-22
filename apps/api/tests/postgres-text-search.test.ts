import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { createPostgresTestApp } from "./postgres-fixture.js";
import { matchingTicketIds, parentTextCandidates } from "../src/tickets/text-search.js";
const url = process.env.TEST_POSTGRES_URL;
test.skipIf(!url)("native substring search covers ticket keys, legacy numbers and live comments", async () => {
  const scope = await createPostgresTestApp(url!, { webRoot: "/nonexistent" });
  const { db } = scope;
  const id = randomUUID(),
    space = "space-core",
    status = "status-task-backlog",
    kind = "type-task";
  const matches = async (needle: string) => {
    const q = matchingTicketIds(true, needle);
    return ((await db.prepare(q.sql).all(...q.params)) as { id: string }[]).some((row) => row.id === id);
  };
  try {
    await db
      .prepare(
        "INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,description,legacy_number,created_at,updated_at,status_changed_at) VALUES(?,9,'PGR-9',?,?,?,'Ёлочка café','Literal %_! test','LEG-303',0,0,0)",
      )
      .run(id, space, kind, status);
    const c = randomUUID();
    await db
      .prepare(
        "INSERT INTO ticket_comments(id,ticket_id,author_name,body,created_at) VALUES(?,?,'Fixture','Комментарий для поиска',0)",
      )
      .run(c, id);
    for (const term of ["елоч", "PGR-9", "G-303", "cafe", "%_!", "ментар"])
      expect(await matches(term), term).toBe(true);
    for (const term of ["not-found", "z_!"]) expect(await matches(term)).toBe(false);
    await db.prepare("UPDATE ticket_comments SET deleted_at=1 WHERE id=?").run(c);
    expect(await matches("ментар")).toBe(false);
    const q = parentTextCandidates(true, ["елоч", "missing"], "t.is_test=0", space, 4);
    expect(await db.prepare(q.sql).all(...q.params)).toHaveLength(1);
  } finally {
    await scope.close();
  }
});

test.skipIf(!url)(
  "parent search ranks matching terms before limiting and confines candidates to the requested space",
  async () => {
    const scope = await createPostgresTestApp(url!, { webRoot: "/nonexistent" });
    const { db } = scope;
    try {
      const insert = db.prepare(
        `INSERT INTO tickets (id,number,key,space_id,type_id,status_id,title,description,created_at,updated_at,status_changed_at,is_test,archived_at,archive_reason,deleted_at)
         VALUES (?,?,?,?,'type-task','status-task-backlog',?,?,0,0,0,?,?,?,?)`,
      );
      for (const [number, space, title, description, test, archived, deleted] of [
        [101, "space-production", "Камера", "Ёлочка café", 0, null, null],
        [102, "space-core", "Камера", "Ёлочка café", 1, null, null],
        [103, "space-core", "Камера", "Ёлочка café", 0, 100, null],
        [104, "space-core", "Камера", "Ёлочка café", 0, null, 100],
        [105, "space-core", "Камера камера камера", "", 0, null, null],
        [106, "space-core", "Камера", "Ёлочка", 0, null, null],
        [107, "space-core", "Café", "Ёлочка", 0, null, null],
        [108, "space-core", "Камера", "Café и Ёлочка", 0, null, null],
      ] as const) {
        await insert.run(
          randomUUID(),
          number,
          "PGR-" + number,
          space,
          title,
          description,
          test,
          archived,
          archived ? "done" : null,
          deleted,
        );
      }
      const terms = ["камера", "елоч", "cafe"];
      for (const words of [terms, [...terms, "missing"]]) {
        const query = parentTextCandidates(true, words, "t.is_test=0", "space-core", 3);
        const rows = (await db.prepare(query.sql).all(...query.params)) as { number: number }[];
        expect(rows.map((row) => row.number)).toEqual([108, 106, 107]);
      }
      const empty = parentTextCandidates(true, ["aaaa", "bbbb", "cccc", "dddd"], "t.is_test=0", "space-core", 3);
      expect(await db.prepare(empty.sql).all(...empty.params)).toHaveLength(0);
    } finally {
      await scope.close();
    }
  },
);
