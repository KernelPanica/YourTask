import { test, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createTestApp, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { readActivityPage } from "../src/integrations/yourdash-activity.js";
import { historyService } from "../src/tickets/history.js";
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
    await app.db
      .prepare("UPDATE ticket_templates SET field_values=? WHERE id='template-story'")
      .run(JSON.stringify({ estimate_days: 2, report_scope: "report-large" }));
    const created = await tickets.create(viewer, {
      spaceId: "space-core",
      typeId: "type-story",
      title: "InitialEstimateEvidence",
      templateId: "template-story",
    });
    const initial = await historyService(app.db).list(created.id);
    expect(initial).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "values.estimate_days", from: null, to: expect.objectContaining({ raw: 2 }) }),
        expect.objectContaining({
          field: "values.report_scope",
          from: null,
          to: expect.objectContaining({ raw: "report-large" }),
        }),
      ]),
    );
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
      reportIncluded: true,
      items: [{ statusId: status.id, leftAt: null, waiting: expect.any(Boolean), countsLoad: expect.any(Boolean) }],
    });
    expect(JSON.stringify(projected)).not.toContain("future-done");
    await app.db.prepare("UPDATE scheme_statuses SET waiting=1, counts_load=1 WHERE id=?").run(status.id);
    const changed = await readActivityPage(
      app.db,
      tickets,
      tql,
      async () => viewer,
      { q: "ReportSnapshotSynthetic", view: "status", offset: 0, limit: 500 },
      false,
    );
    expect(changed.items[0]).toMatchObject({ status: { items: [{ waiting: true, countsLoad: true }] } });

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

    // The final reopened closure uses recorded values, never later edits.
    for (const [offset, field, raw] of [
      [-5000, "values.estimate_days", "5"],
      [-4000, "status", { id: "done-one", name: "Done", category: "done" }],
      [-4000, "outcome", "done"],
      [-3000, "status", status],
      [-2500, "values.estimate_days", "7"],
      [-2000, "status", { id: "done-two", name: "Done", category: "done" }],
      [-2000, "outcome", "done"],
      [-1000, "values.estimate_days", "9"],
    ] as const)
      await app.db
        .prepare(
          "INSERT INTO ticket_history(ticket_id,at,actor_name,source,field,to_value) VALUES(?,?,'Synthetic','person',?,?)",
        )
        .run(row.id, now + offset, field, JSON.stringify({ raw, text: String(raw) }));
    const closed = await readActivityPage(
      app.db,
      tickets,
      tql,
      async () => viewer,
      { q: "ReportSnapshotSynthetic", view: "status", offset: 0, limit: 500 },
      false,
    );
    expect(closed.items[0]).toMatchObject({
      status: {
        sizeValues: { "field-estimate-days": "2" },
        closureSizeValues: { "field-estimate-days": "7", "report-field": null, "field-size": null },
      },
    });
    const original = tickets.access.maskedFieldsFor;
    tickets.access.maskedFieldsFor = async () =>
      new Map([[row.id, new Set(["size", "estimate_days", "report_scope"])]]);
    expect(await reportComplexity(app.db, tickets, [row.id], accs, new Map([[row.key, now - 2000]]))).toEqual({
      fields: [],
      values: new Map(),
      closureValues: new Map(),
    });
    tickets.access.maskedFieldsFor = original;
    const title = new Map(accs);
    title.set(row.id, { ...accs.get(row.id)!, level: "title" });
    expect(await reportComplexity(app.db, tickets, [row.id], title, new Map([[row.key, now - 2000]]))).toEqual({
      fields: [],
      values: new Map(),
      closureValues: new Map(),
    });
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
    // Both the feature type and severity field are installation-specific.
    await app.db.prepare("UPDATE ticket_types SET key='delivery' WHERE id='type-story'").run();
    await app.db.prepare("UPDATE ticket_fields SET key='impact' WHERE id='field-severity'").run();
    await app.db
      .prepare("UPDATE tickets SET type_id='type-bug',status_id='status-bug-test',field_values=? WHERE id=?")
      .run(JSON.stringify({ impact: "impact-urgent" }), rows[1]!.id);
    await app.db
      .prepare("INSERT INTO ticket_field_options(id,field_id,label,position) VALUES(?,?,?,10)")
      .run("impact-urgent", "field-severity", "Urgent");
    const config = (await app.db
      .prepare("SELECT config_json FROM workflow_type_bindings WHERE type_id='type-bug'")
      .get()) as { config_json: string };
    const binding = JSON.parse(config.config_json);
    binding.severity.blockingOptionIds = ["impact-urgent"];
    await app.db
      .prepare("UPDATE workflow_type_bindings SET config_json=? WHERE type_id='type-bug'")
      .run(JSON.stringify(binding));
    const critical = async () =>
      (await visibleTestBugs(app.db, tickets, viewer, ctx, accs, [rows[0]!.id], cutoff + 6000)).get(rows[0]!.key)
        ?.bugs[0]?.critical;
    expect(await critical()).toBe(true);
    const originalMasks = tickets.access.maskedFieldsFor;
    tickets.access.maskedFieldsFor = async () => new Map([[rows[1]!.id, new Set(["impact"])]]);
    expect(await critical()).toBeNull();
    tickets.access.maskedFieldsFor = originalMasks;
    await app.db
      .prepare("UPDATE tickets SET field_values=? WHERE id=?")
      .run(JSON.stringify({ impact: "field-severity-critical" }), rows[1]!.id);
    expect(await critical()).toBe(false);
    await app.db
      .prepare("UPDATE tickets SET field_values=? WHERE id=?")
      .run(JSON.stringify({ impact: "retired" }), rows[1]!.id);
    expect(await critical()).toBeNull();
  } finally {
    await app.close();
  }
});
