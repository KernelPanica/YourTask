import { generateKeyPairSync, sign } from "node:crypto";
import { test, expect } from "vitest";
import { createTestApp, signIn, csrf } from "./helpers.js";
import { ticketService } from "../src/tickets/service.js";
import { canExportRoster, rosterExport } from "../src/integrations/roster-export.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";

test("roster export requires fresh app administration, current linked scope and minimises successful audit", async () => {
  const signer = generateKeyPairSync("ed25519");
  const app = await createTestApp({
    yourDashDelegationPublicKey: signer.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  });
  try {
    await app.db
      .prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-anna')")
      .run();
    const { user: admin } = await signIn(app, { login: "admin" }),
      { user: member } = await signIn(app, { login: "anna" });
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
    const administratorId = (await admin.request("GET", "/api/v1/me")).json().user.id;
    const people = await orm(app.db).select().from(users).all();
    const actor = people.find((u) => u.id === id)!;
    const superadmin = people.find((u) => u.id === administratorId)!;
    expect(superadmin).toMatchObject({ role: "superadmin", isTest: false, yourspaceSubject: "ys-test-admin" });
    const tickets = ticketService(app.db, "AOS");
    const assertion = (subject: string, write = false) => {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url"),
        now = Math.floor(Date.now() / 1000);
      const content =
        encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" }) +
        "." +
        encode({
          iss: "yourdash",
          aud: "urn:yourtask:yourdash:" + (write ? "work-write" : "people"),
          scope: write ? "work:write" : "people:read",
          sub: subject,
          iat: now,
          exp: now + 45,
        });
      return "Bearer " + content + "." + sign(null, Buffer.from(content), signer.privateKey).toString("base64url");
    };
    const capability = async () =>
      app.inject({
        url: "/api/v1/integrations/yourdash/people?scope=current",
        headers: { authorization: assertion(actor.yourspaceSubject!) },
      });

    const read = (viewer = actor, subjectIds = [actor.yourspaceSubject!], audit = true) =>
      rosterExport(app.db, tickets, viewer, { subjectIds, columns: ["displayName"], audit });
    for (const profile of ["profile-member", "profile-guild-lead", "profile-space-admin", "profile-administrator"]) {
      await app.db
        .prepare("UPDATE access_grants SET profile_id=?,space_id=? WHERE id=?")
        .run(profile, profile === "profile-administrator" ? null : "space-production", grant.json().id);
      if (profile === "profile-administrator") {
        expect(await read()).toEqual({ allowed: true });
        expect((await capability()).json().canExport).toBe(true);
        const ctx = await tickets.access.context(actor);
        expect(
          canExportRoster({
            ...ctx,
            grants: ctx.grants.map((grant) => ({ ...grant, rights: { ...grant.rights, export: [] } })),
          }),
        ).toBe(false);
      } else await expect(read()).rejects.toMatchObject({ code: "forbidden" });
    }
    await expect(read(actor, ["unknown"])).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      rosterExport(app.db, tickets, actor, { subjectIds: [actor.yourspaceSubject!], columns: ["phone"], audit: true }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await app.db.prepare("DELETE FROM access_grants WHERE id=?").run(grant.json().id);
    await expect(read()).rejects.toMatchObject({ code: "forbidden" });
    expect((await capability()).json().canExport).toBe(false);
    const command = {
      action: "roster-export",
      subjectIds: [superadmin.yourspaceSubject!],
      columns: ["displayName"],
      audit: false,
    };
    const route = await app.inject({
      method: "POST",
      url: "/api/v1/integrations/yourdash/commands",
      headers: { authorization: assertion(superadmin.yourspaceSubject!, true) },
      payload: command,
    });
    expect(route.statusCode, route.body).toBe(200);
    expect(route.json()).toEqual({ allowed: true });
    const wrongAudience = await app.inject({
      method: "POST",
      url: "/api/v1/integrations/yourdash/commands",
      headers: { authorization: assertion(superadmin.yourspaceSubject!) },
      payload: command,
    });
    expect(wrongAudience.statusCode).toBe(401);
    expect(await read(superadmin, [superadmin.yourspaceSubject!], false)).toEqual({ allowed: true });
    expect(await read(superadmin, [superadmin.yourspaceSubject!])).toEqual({ allowed: true });
    const logs = await app.db.prepare("SELECT * FROM security_events WHERE action='export.yourdash.roster'").all();
    expect(logs).toHaveLength(2);
    for (const log of logs) {
      const serial = JSON.stringify(log);
      expect(serial).not.toContain("ys-test-");
      expect(serial).not.toContain("displayName");
      expect(serial).toContain("columnCount");
    }
    await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(superadmin.id);
    await expect(read(superadmin, [superadmin.yourspaceSubject!])).rejects.toMatchObject({ code: "forbidden" });
  } finally {
    await app.close();
  }
});
