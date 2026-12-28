import { test, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createTestApp, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { readActivityPage } from "../src/integrations/yourdash-activity.js";
import { reportComplexity } from "../src/integrations/report-complexity.js";
import { visibleTestBugs } from "../src/integrations/quality-report.js";

test("same report snapshot returns configured assigned estimates, protects masked/title-only rows and cuts future status events", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-admin'").run();
    const viewer = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-admin")).get())!;
    const status = (await app.db
      .prepare("SELECT id,name,category FROM scheme_statuses WHERE scheme_id='scheme-story' ORDER BY position LIMIT 1")
      .get()) as { id: string; name: string; category: string };
    const now = Date.now();
    await app.db
      .prepare(
        "INSERT INTO estimate_scales(id,key,name,kind,created_at,updated_at) VALUES('report-scale','report_scope','Synthetic scope','ordinal',?,?)",
      )
      .run(now, now);
    await app.db
      .prepare(
        "INSERT INTO estimate_scale_values(id,scale_id,label,position) VALUES('report-large','report-scale','Custom large',0)",
      )
      .run();
    await app.db
      .prepare(
        "INSERT INTO ticket_fields(id,key,name,kind,scale_id,created_at,updated_at) VALUES('report-field','report_scope','Synthetic scope','estimate','report-scale',?,?)",
      )
      .run(now, now);
    await app.db
      .prepare("INSERT INTO ticket_type_fields(type_id,field_id,position) VALUES('type-story','report-field',99)")
      .run();
    await insertLoadTickets(app.db, "space-core", 1, () => ({
      statusId: status.id,
      title: "ReportSnapshotSynthetic",
      fields: { size: "scale-tshirt-xl", estimate_days: "2", report_scope: "report-large" },
    }));
    const row = (await app.db.prepare("SELECT id,key FROM tickets WHERE title='ReportSnapshotSynthetic'").get()) as {
      id: string;
      key: string;
    };
    for (const [at, value] of [
      [Date.now() - 86400000, status],
      [Date.now() + 86400000, { id: "future-done", name: "Future Done", category: "done" }],
    ] as const)
      await app.db
        .prepare(
          "INSERT INTO ticket_history(ticket_id,at,actor_name,source,field,to_value) VALUES(?,?,'Synthetic','person','status',?)",
        )
        .run(row.id, at, JSON.stringify({ raw: value, text: value.name }));
    const tickets = ticketService(app.db, "AOS"),
      tql = tqlService(app.db, tickets),
      ctx = await tickets.access.context(viewer),
      accs = await tickets.access.evaluateMany(viewer, [row.id], ctx);
    const page = await readActivityPage(
      app.db,
      tickets,
      tql,
      async () => viewer,
      { q: "ReportSnapshotSynthetic", view: "status", offset: 0, limit: 500 },
      false,
    );
    expect("asOf" in page).toBe(true);
    if (!("complexityFields" in page)) throw new Error("Missing same-snapshot fields");
    expect(page.complexityFields.map((f) => f.id)).toEqual(
      expect.arrayContaining(["field-size", "field-estimate-days", "report-field"]),
    );
    const projected = page.items[0]!;
    if (!("status" in projected)) throw new Error("Missing full history");
    expect(projected.status).toMatchObject({
      asOf: page.asOf,
      sizeValues: { "field-size": "scale-tshirt-xl", "field-estimate-days": "2", "report-field": "report-large" },
      wipIncluded: true,
      items: [{ statusId: status.id, leftAt: null, waiting: expect.any(Boolean) }],
    });
    expect(JSON.stringify(projected)).not.toContain("future-done");
    await app.db.prepare("UPDATE scheme_statuses SET waiting=1 WHERE id=?").run(status.id);
    const changed = await readActivityPage(
      app.db,
      tickets,
      tql,
      async () => viewer,
      { q: "ReportSnapshotSynthetic", view: "status", offset: 0, limit: 500 },
      false,
    );
    expect(changed.items[0]).toMatchObject({ status: { items: [{ waiting: true }] } });

    expect(page.complexityFields.find((f) => f.id === "report-field")).toMatchObject({
      key: "report_scope",
      scaleId: "report-scale",
      values: [{ id: "report-large", label: "Custom large" }],
    });
    await app.db
      .prepare("INSERT INTO import_ticket_aliases(ticket_id,alias) VALUES(?,?),(?,?)")
      .run(row.id, "LEG-1", row.id, "LEG-2");
    const aliases = await readActivityPage(
      app.db,
      tickets,
      tql,
      async () => viewer,
      { q: `key in ("${row.key}","LEG-1","LEG-2")`, view: "status", offset: 0, limit: 500 },
      false,
    );
    expect(aliases.total).toBe(1);
    expect(aliases.items.map((r) => r.key)).toEqual([row.key]);

    const original = tickets.access.maskedFieldsFor;
    tickets.access.maskedFieldsFor = async () =>
      new Map([[row.id, new Set(["size", "estimate_days", "report_scope"])]]);
    expect(await reportComplexity(app.db, tickets, [row.id], accs)).toEqual({ fields: [], values: new Map() });
    tickets.access.maskedFieldsFor = original;
    const title = new Map(accs);
    title.set(row.id, { ...accs.get(row.id)!, level: "title" });
    expect(await reportComplexity(app.db, tickets, [row.id], title)).toEqual({ fields: [], values: new Map() });
  } finally {
    await app.close();
  }
});
test("QA bug has one canonical feature; duplicate selected IDs do not duplicate bug and future observations are outside cutoff", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-admin'").run();
    const viewer = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-admin")).get())!;
    const status = (await app.db
      .prepare("SELECT id FROM scheme_statuses WHERE scheme_id='scheme-story' ORDER BY position LIMIT 1")
      .get()) as { id: string };
    const cutoff = Date.now() - 10000;
    await insertLoadTickets(app.db, "space-core", 3, (i) => ({
      statusId: status.id,
      title: "ReportQaSynthetic" + i,
      fields: { severity: "field-severity-critical" },
      createdAt: i === 2 ? cutoff + 5000 : cutoff - 1000,
    }));
    const rows = (await app.db
      .prepare("SELECT id,key FROM tickets WHERE title LIKE 'ReportQaSynthetic%' ORDER BY title")
      .all()) as { id: string; key: string }[];
    await app.db
      .prepare("INSERT INTO ticket_rework(ticket_id,feature_id,found_in) VALUES(?,?,'after_done')")
      .run(rows[1]!.id, rows[0]!.id);
    await expect(
      app.db
        .prepare("INSERT INTO ticket_rework(ticket_id,feature_id,found_in) VALUES(?,?,'after_done')")
        .run(rows[1]!.id, rows[2]!.id),
    ).rejects.toThrow();
    const tickets = ticketService(app.db, "AOS"),
      ctx = await tickets.access.context(viewer),
      accs = await tickets.access.evaluateMany(
        viewer,
        rows.map((r) => r.id),
        ctx,
      );
    expect(
      (await visibleTestBugs(app.db, tickets, viewer, ctx, accs, [rows[0]!.id], cutoff)).get(rows[0]!.key)?.bugs,
    ).toEqual([]);
    expect(
      (await visibleTestBugs(app.db, tickets, viewer, ctx, accs, [rows[0]!.id, rows[0]!.id], cutoff + 6000)).get(
        rows[0]!.key,
      )?.bugs,
    ).toHaveLength(1);
  } finally {
    await app.close();
  }
});
