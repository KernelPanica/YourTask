import { expect, test } from "vitest";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

test("first login, repeat login and final role revocation leave no project data or catalogue access", async () => {
  const app = await createTestApp();
  try {
    const admin = (await signIn(app, { login: "admin" })).user;
    // The test administrator normally issues test-only grants. The newly provisioned
    // identity is non-test, so create the fixtures in the same visibility partition.
    const adminId = (await admin.request("GET", "/api/v1/me")).json().user.id;
    await app.db.prepare("UPDATE users SET is_test=0 WHERE id=?").run(adminId);
    const send = async (actor: Client, method: string, url: string, body: unknown) =>
      actor.request(method, "/api/v1/" + url, body, await csrf(actor));
    const task = await send(admin, "POST", "tickets", {
      spaceId: "space-production",
      typeId: "type-task",
      title: "Internal launch plan",
    });
    expect(task.statusCode).toBe(201);
    const board = await send(admin, "POST", "boards", {
      name: "Internal",
      spaceId: "space-production",
      query: 'space="space-production"',
    });
    expect(board.statusCode).toBe(201);
    const newUser = (await signIn(app, { login: "vera" })).user;
    const self = async (actor: Client) => (await actor.request("GET", "/api/v1/me")).json();
    const person = (await self(newUser)).user.id;
    const privacy = async (actor: Client) => {
      expect(await self(actor)).toMatchObject({
        hasWorkspaceAccess: false,
        canAdminister: false,
        canEditTicketTypes: false,
      });
      expect((await actor.request("GET", "/api/v1/me/sessions")).statusCode).toBe(200);
      const maintenance = await actor.request("GET", "/api/v1/maintenance");
      expect(maintenance.statusCode).toBe(200);
      expect(maintenance.json().canManage).toBe(false);
      expect((await actor.request("GET", "/api/v1/admin/maintenance")).statusCode).toBe(403);
      for (const path of ["spaces", "boards"]) {
        const res = await actor.request("GET", "/api/v1/" + path);
        expect(res.statusCode).toBe(200);
        expect(res.json().items).toEqual([]);
      }
      for (const path of [
        "tickets/" + task.json().key,
        "boards/" + board.json().id,
        "people",
        "feature-teams",
        "guilds",
        "ticket-types",
        "fields",
        "access/roles?spaceId=space-direction",
        "access/roles?spaceId=space-core",
        "tickets?spaceId=space-production",
      ]) {
        const res = await actor.request("GET", "/api/v1/" + path);
        expect([403, 404], path + " " + res.statusCode).toContain(res.statusCode);
        expect(res.body).not.toContain("Internal launch plan");
      }
      expect(
        (
          await send(actor, "POST", "tickets", {
            spaceId: "space-production",
            typeId: "type-task",
            title: "Not allowed",
          })
        ).statusCode,
      ).toBe(403);
      expect(await app.db.prepare("SELECT id FROM boards WHERE owner_id=?").get(person)).toBeFalsy();
    };
    await privacy(newUser);
    await privacy((await signIn(app, { login: "vera" })).user);
    const grant = await send(admin, "POST", "access/grants", {
      subject: { kind: "person", id: person },
      place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
      profileId: "profile-reader",
    });
    expect(grant.statusCode).toBe(201);
    expect((await self(newUser)).hasWorkspaceAccess).toBe(true);
    expect((await newUser.request("GET", "/api/v1/tickets/" + task.json().key)).statusCode).toBe(200);
    expect((await newUser.request("GET", "/api/v1/spaces")).json().items).toMatchObject([
      { id: "space-production", rights: ["view"] },
    ]);
    expect(
      (await admin.request("DELETE", "/api/v1/access/grants/" + grant.json().id, undefined, await csrf(admin)))
        .statusCode,
    ).toBe(204);
    await privacy(newUser);
  } finally {
    await app.close();
  }
});
