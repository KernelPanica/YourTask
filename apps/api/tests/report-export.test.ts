import { roadmapDimensions } from "../src/integrations/roadmap-dimensions.js";
import { test, expect } from "vitest";
import { createTestApp, signIn, csrf } from "./helpers.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { exportSelection } from "../src/integrations/report-export.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
test("report export requires explicit authority and records a successful report once", async () => {
  const app = await createTestApp();
  try {
    await app.db
      .prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-anna')")
      .run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: member } = await signIn(app, { login: "anna" });
    const id = (await member.request("GET", "/api/v1/me")).json().user.id;
    const grant = await admin.request(
      "POST",
      "/api/v1/access/grants",
      {
        subject: { kind: "person", id },
        place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
        profileId: "profile-member",
      },
      await csrf(admin),
    );
    expect(grant.statusCode, grant.body).toBe(201);
    const res = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "ExportSelectionProbe", spaceId: "space-production", typeId: "type-task" },
      await csrf(admin),
    );
    expect(res.statusCode, res.body).toBe(201);
    const people = await orm(app.db).select().from(users).all();
    const tickets = ticketService(app.db, "AOS"),
      tql = tqlService(app.db, tickets);
    const read = (who: (typeof people)[number]) => exportSelection(app.db, tickets, tql, who, "ExportSelectionProbe");
    const actor = people.find((u) => u.id === id)!;
    const visible = await roadmapDimensions(app.db, tickets, actor, [res.json().id]);
    expect(visible.get(res.json().id)).toMatchObject({ team: [], guild: [], goal: [], parent: [], size: null });
    expect((await tql.search(actor, { q: "ExportSelectionProbe" })).total).toBe(1);
    await expect(read(actor)).rejects.toMatchObject({ code: "forbidden" });
    const approved = () => exportSelection(app.db, tickets, tql, actor, "ExportSelectionProbe", true);
    await expect(approved()).rejects.toMatchObject({ code: "forbidden" });
    for (const profile of ["profile-guild-lead", "profile-space-admin", "profile-administrator"]) {
      // Only this disposable grant changes. All three profiles have the ordinary Task export right.
      await app.db
        .prepare("UPDATE access_grants SET profile_id=?,space_id=? WHERE id=?")
        .run(profile, profile === "profile-administrator" ? null : "space-production", grant.json().id);
      const access = await tickets.access.evaluate(actor, res.json().id);
      expect(access.rights.has("export")).toBe(true);
      if (profile === "profile-guild-lead") expect((await approved()).items).toHaveLength(1);
      if (profile === "profile-administrator") expect((await read(actor)).items).toHaveLength(1);
      else await expect(read(actor)).rejects.toMatchObject({ code: "forbidden" });
    }
    await app.db.prepare("DELETE FROM access_grants WHERE id=?").run(grant.json().id);
    await expect(read(actor)).rejects.toMatchObject({ code: "forbidden" });
    expect((await read(people.find((u) => u.role === "superadmin")!)).items).toHaveLength(1);
    expect(await app.db.prepare("SELECT id FROM security_events WHERE action='export.yourdash'").all()).toHaveLength(3);
  } finally {
    await app.close();
  }
});
