import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { openActivityStream } from "../src/integrations/yourdash-report.js";
import { createTestApp, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";

test("aborting a report during projection or backpressure releases the read without a commit frame", async () => {
  const app = await createTestApp();
  const db = app.db;
  const prepare = db.prepare.bind(db);
  try {
    await signIn(app, { login: "admin" });
    await prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-admin'").run();
    const admin = await orm(db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-admin")).get();
    if (!admin) throw new Error("Missing synthetic user");
    const status = (await prepare(
      "SELECT s.id FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id WHERE sc.type_id='type-story' AND sc.space_id IS NULL ORDER BY s.position LIMIT 1",
    ).get()) as { id: string };
    await insertLoadTickets(db, "space-core", 207, () => ({
      statusId: status.id,
      title: "漢".repeat(220),
      fields: {},
    }));
    const tickets = ticketService(db, "AOS"),
      tql = tqlService(db, tickets);
    for (const phase of ["query", "backpressure"]) {
      const abort = new AbortController();
      let projected = 0,
        histories = 0;
      db.prepare = (sql: string) => {
        const stmt = prepare(sql);
        if (sql.includes("FROM ticket_history h")) histories++;
        if (sql.includes("tt.activity_category")) {
          const all = stmt.all.bind(stmt);
          stmt.all = async (...params) => {
            projected++;
            const rows = await all(...params);
            if (phase === "query") abort.abort();
            return rows;
          };
        }
        return stmt;
      };
      const stream = await openActivityStream(db, tickets, tql, async () => admin, abort.signal);
      try {
        if (phase === "backpressure") {
          await vi.waitFor(() => expect(stream.writableNeedDrain).toBe(true), { timeout: 5000, interval: 10 });
          abort.abort();
        }
        let bytes = "";
        for await (const part of stream) bytes += part.toString("utf8");
        const frames = bytes
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).kind);
        expect(frames).toEqual(phase === "query" ? ["start"] : ["start", "tickets"]);
        expect(projected).toBe(1);
        expect(histories).toBe(phase === "query" ? 0 : 1);
      } finally {
        abort.abort();
        stream.destroy();
        db.prepare = prepare;
      }
      expect(await db.transaction(async () => await prepare("SELECT 1 AS n").get())()).toEqual({ n: 1 });
    }
  } finally {
    db.prepare = prepare;
    await app.close();
  }
}, 30000);
