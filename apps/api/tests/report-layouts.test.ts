import { test, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createTestApp, signIn, csrf } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import { reportLayouts } from "../src/integrations/report-layouts.js";

test("PM shares scoped layout, readers keep private copies, and normal saved filters remain independent", async () => {
  const app = await createTestApp();
  try {
    const { user: admin } = await signIn(app, { login: "admin" });
    const created = await admin.request(
      "POST",
      "/api/v1/spaces",
      { name: "Отчёты", slug: "dash-layouts" },
      await csrf(admin),
    );
    expect(created.statusCode).toBe(201);
    const spaceId = created.json().id;
    const user = async (login: string) =>
      (await orm(app.db)
        .select()
        .from(users)
        .where(eq(users.yourspaceSubject, "ys-test-" + login))
        .get())!;
    const pm = await user("ben");
    const reader = await user("anna");
    for (const [id, profile, account] of [
      ["lay-pm", "profile-team-pm", pm.id],
      ["lay-reader", "profile-reader", reader.id],
    ]) {
      await app.db
        .prepare(
          "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES(?,?,'person',?,?,1)",
        )
        .run(id, profile, account, spaceId);
    }
    const tickets = ticketService(app.db, "AOS");
    const tql = tqlService(app.db, tickets);
    const api = reportLayouts(app.db, tql);
    const input = {
      action: "save" as const,
      spaceId,
      name: "Релиз",
      widgets: ["statuses", "assignees"],
      query: "type = story or type = task order by priority desc",
    };
    const { id } = await api.change(pm, input);
    const view = async () => (await api.list(reader)).items.find((item) => item.id === id);
    const shared = await view();
    expect(shared).toMatchObject({ name: "Релиз", spaceId, canEdit: false, revision: 1, widgets: input.widgets });
    expect(shared!.query).toContain(spaceId);
    expect((await tql.parse(shared!.query)).where?.kind).toBe("and");
    expect((await tql.parse(shared!.query)).orderBy).toHaveLength(1);
    expect((await tql.filters(reader)).some((item) => item.id === id)).toBe(false);
    await expect(tql.deleteFilter(pm, id)).rejects.toMatchObject({ status: 404 });
    await expect(api.change(reader, input)).rejects.toMatchObject({ status: 403 });
    await expect(api.change(reader, { ...input, id, revision: 1 })).rejects.toMatchObject({ status: 404 });
    const copy = await api.change(reader, { ...input, spaceId: null, name: "Моя", widgets: ["flow"] });
    expect((await api.list(pm)).items.map((item) => item.id)).not.toContain(copy.id);
    expect(await view()).toEqual(shared);
    await api.change(pm, { ...input, id, revision: 1, query: shared!.query, name: "Статусы" });
    expect(await view()).toMatchObject({ name: "Статусы", revision: 2, query: shared!.query });
    await expect(api.change(pm, { ...input, id, revision: 1 })).rejects.toMatchObject({ status: 409 });
    await app.db.prepare("DELETE FROM access_grants WHERE id='lay-reader'").run();
    expect(await view()).toBeUndefined();
    expect((await api.list(reader)).items.map((item) => item.id)).toContain(copy.id);
    await api.change(pm, { action: "delete", id, revision: 2 });
    expect((await api.list(pm)).items.map((item) => item.id)).not.toContain(id);
  } finally {
    await app.close();
  }
});

test("report publishing stays within the assigned area and responds to role changes independently of downloads", async () => {
  const app = await createTestApp();
  try {
    const { user: admin } = await signIn(app, { login: "admin" });
    const createSpace = async (name: string) => {
      const result = await admin.request("POST", "/api/v1/spaces", { name }, await csrf(admin));
      expect(result.statusCode, result.body).toBe(201);
      return result.json().id as string;
    };
    const local = await createSpace("Team reports"),
      other = await createSpace("Restricted reports");
    const guard = await admin.request(
      "PUT",
      "/api/v1/access/roles/policy",
      { spaceId: other, policy: "direct" },
      await csrf(admin),
    );
    expect(guard.statusCode, guard.body).toBe(204);
    const actor = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-anna")).get())!;
    const api = reportLayouts(app.db, tqlService(app.db, ticketService(app.db, "AOS")));
    const input = {
      action: "save" as const,
      spaceId: local,
      name: "Weekly",
      widgets: ["statuses"],
      query: "type = task",
    };
    for (const [profile, allowed] of [
      ["reader", false],
      ["observer", false],
      ["member", false],
      ["team-pm", true],
      ["guild-lead", true],
      ["space-admin", true],
      ["administrator", true],
    ] as const) {
      const response = await admin.request(
        "POST",
        "/api/v1/access/grants",
        {
          subject: { kind: "person", id: actor.id },
          place: {
            spaceId: profile === "administrator" ? null : local,
            branchKey: null,
            fieldKey: null,
            fieldValue: null,
          },
          profileId: "profile-" + profile,
        },
        await csrf(admin),
      );
      expect(response.statusCode, response.body).toBe(201);
      const spaces = (await api.list(actor)).spaces;
      expect(spaces.find((s) => s.id === local)?.canPublish, profile).toBe(allowed);
      expect(spaces.find((s) => s.id === other)?.canPublish, profile).not.toBe(true);
      await expect(api.change(actor, { ...input, spaceId: other })).rejects.toMatchObject({ status: 403 });
      if (allowed) {
        const { id } = await api.change(actor, { ...input, name: profile });
        expect((await api.list(actor)).items.some((item) => item.id === id)).toBe(true);
      } else {
        await expect(api.change(actor, input)).rejects.toMatchObject({ status: 403 });
      }
      const revoked = await admin.request(
        "DELETE",
        "/api/v1/access/grants/" + response.json().id,
        undefined,
        await csrf(admin),
      );
      expect(revoked.statusCode, revoked.body).toBe(204);
      await expect(api.change(actor, input)).rejects.toMatchObject({ status: 403 });
    }
  } finally {
    await app.close();
  }
}, 30000);
