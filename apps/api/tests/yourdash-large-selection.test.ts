import { test, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createTestApp, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { readActivityPage } from "../src/integrations/yourdash-activity.js";
import { exportSelection } from "../src/integrations/report-export.js";
import { visibleTestBugs } from "../src/integrations/quality-report.js";

test("5201 synthetic tickets have one complete status snapshot and authorized logged export", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-admin'").run();
    const viewer = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-admin")).get())!;
    const status = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category='queue' LIMIT 1").get()) as {
      id: string;
    };
    await insertLoadTickets(app.db, "space-core", 5201, () => ({
      statusId: status.id,
      title: "LargeSelectionSyntheticOnly",
      fields: {},
    }));
    const tickets = ticketService(app.db, "AOS"),
      tql = tqlService(app.db, tickets),
      query = { q: "LargeSelectionSyntheticOnly", view: "status" as const, offset: 0, limit: 6000 };
    const result = await readActivityPage(app.db, tickets, tql, async () => viewer, query, false);
    expect(result.total).toBe(5201);
    expect(result.items).toHaveLength(5201);
    expect(new Set(result.items.map((item) => item.key)).size).toBe(5201);
    await expect(
      readActivityPage(app.db, tickets, tql, async () => viewer, { ...query, limit: 500 }, false),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect((await exportSelection(app.db, tickets, tql, viewer, query.q)).items).toHaveLength(5201);
    expect(await app.db.prepare("SELECT id FROM security_events WHERE action='export.yourdash'").all()).toHaveLength(1);
  } finally {
    await app.close();
  }
}, 30000);

test("hidden QA data creates generic incomplete coverage without exposing its key, time or severity", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-admin'").run();
    const viewer = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-admin")).get())!;
    const status = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category='queue' LIMIT 1").get()) as {
      id: string;
    };
    await insertLoadTickets(app.db, "space-core", 2, (i) => ({
      statusId: status.id,
      title: "QaCoverage-" + i,
      fields: { severity: "field-severity-critical" },
    }));
    const rows = (await app.db
      .prepare("SELECT id,key FROM tickets WHERE title LIKE 'QaCoverage-%' ORDER BY title")
      .all()) as { id: string; key: string }[];
    await app.db
      .prepare("INSERT INTO ticket_rework(ticket_id,feature_id,found_in) VALUES(?,?,?)")
      .run(rows[1]!.id, rows[0]!.id, "after_done");
    const tickets = ticketService(app.db, "AOS"),
      ctx = await tickets.access.context(viewer),
      accs = await tickets.access.evaluateMany(viewer, [rows[0]!.id], ctx);
    const original = tickets.access.evaluateMany;
    tickets.access.evaluateMany = async () => new Map();
    const result = await visibleTestBugs(app.db, tickets, viewer, ctx, accs, [rows[0]!.id]);
    tickets.access.evaluateMany = original;
    expect(result.get(rows[0]!.key)).toEqual({ bugs: [], complete: false });
    expect(JSON.stringify([...result])).not.toContain(rows[1]!.key);
  } finally {
    await app.close();
  }
});
