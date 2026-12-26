import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test, vi } from "vitest";
import { createTestApp, signIn, csrf } from "./helpers.js";
import { grantManagement } from "./role-fixtures.js";
import { insertLoadTickets } from "./load-tickets.js";

const signer = generateKeyPairSync("ed25519");
const publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const endpoint = "/api/v1/integrations/yourdash/work-filters";
function assertion(scope = "work") {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" })}.${encode({ iss: "yourdash", aud: `urn:yourtask:yourdash:${scope}`, scope: `${scope}:read`, sub: "ys-test-ben", iat: now, exp: now + 45 })}`;
  return `Bearer ${body}.${sign(null, Buffer.from(body), signer.privateKey).toString("base64url")}`;
}

test("work filters require work delegation and a live non-test viewer", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    for (const authorization of [undefined, assertion("people")]) {
      expect((await app.inject({ url: endpoint, headers: authorization ? { authorization } : {} })).statusCode).toBe(
        401,
      );
    }
    expect((await app.inject({ url: endpoint, headers: { authorization: assertion() } })).statusCode).toBe(403);
    await app.db.prepare("UPDATE users SET is_test=0, deactivated_at=1 WHERE yourspace_subject='ys-test-ben'").run();
    expect((await app.inject({ url: endpoint, headers: { authorization: assertion() } })).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test("facets cover 5001 active tickets, roundtrip IDs in TQL, and exclude private, title-only, masked and test metadata", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    const db = app.db;
    await db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: ben } = await signIn(app, { login: "ben" });
    const benId = (await ben.request("GET", "/api/v1/me")).json().user.id;
    await grantManagement(admin, benId, "profile-team-pm", "space-core");
    const status = (await db.prepare("SELECT id FROM scheme_statuses LIMIT 1").get()) as { id: string };
    for (const id of ["facet-team", "private-team", "title-team", "archived-team", "test-team"]) {
      await db
        .prepare("INSERT INTO feature_teams(id,name,is_test,created_at,updated_at) VALUES(?,?,?,0,0)")
        .run(id, id, Number(id === "test-team"));
    }
    await insertLoadTickets(db, "space-core", 5001, () => ({
      statusId: status.id,
      title: "Facet load",
      fields: { team: "facet-team" },
      assignee: benId,
    }));
    const create = async (team: string, spaceId = "space-core") => {
      const res = await admin.request(
        "POST",
        "/api/v1/tickets",
        { title: team, typeId: "type-task", spaceId },
        await csrf(admin),
      );
      expect(res.statusCode, res.body).toBe(201);
      const ticket = res.json();
      await db.prepare("UPDATE tickets SET field_values=? WHERE id=?").run(JSON.stringify({ team }), ticket.id);
      return ticket;
    };
    await create("private-team", "space-direction");
    const title = await create("title-team");
    const res = await admin.request(
      "PUT",
      `/api/v1/tickets/${title.key}/visibility`,
      { version: title.version, visibility: "title_only", allow: [] },
      await csrf(admin),
    );
    expect(res.statusCode, res.body).toBe(200);
    const archived = await create("archived-team");
    await db.prepare("UPDATE tickets SET archived_at=1, archive_reason='unmarked' WHERE id=?").run(archived.id);
    await create("test-team");
    const read = () => app.inject({ url: endpoint, headers: { authorization: assertion() } });
    const prepare = vi.spyOn(db, "prepare");
    const result = await read();
    const statements = prepare.mock.calls.map(([sql]) => sql);
    prepare.mockRestore();
    expect(statements.some((sql) => /ticket_history/i.test(sql))).toBe(false);
    expect(statements.length).toBeLessThan(400);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.json()).toEqual({
      spaces: [{ id: "space-core", name: expect.any(String) }],
      featureTeams: [{ id: "facet-team", name: "facet-team" }],
      assignees: [{ id: benId, name: expect.any(String) }],
    });
    for (const [field, id] of [
      ["space", "space-core"],
      ["team", "facet-team"],
      ["assignee", benId],
    ]) {
      const q = `${field} = ${JSON.stringify(id)}`;
      const response = await app.inject({
        url: "/api/v1/integrations/yourdash/tickets?q=" + encodeURIComponent(q) + "&limit=1",
        headers: { authorization: assertion() },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().total).toBeGreaterThanOrEqual(5001);
    }
    await db
      .prepare(
        "INSERT INTO field_masks(field_id,profile_id) VALUES('field-team','profile-team-pm') ON CONFLICT DO NOTHING",
      )
      .run();
    expect((await read()).json().featureTeams).toEqual([]);
    await db.prepare("DELETE FROM access_grants WHERE subject_kind='person' AND subject_id=?").run(benId);
    expect((await read()).json()).toEqual({ spaces: [], featureTeams: [], assignees: [] });
  } finally {
    await app.close();
  }
}, 60000);
