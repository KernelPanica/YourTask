import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadConfig } from "../src/config.js";
import { createTestApp } from "./helpers.js";

const signer = generateKeyPairSync("ed25519");
const otherSigner = generateKeyPairSync("ed25519");
const publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const endpoint = (subject = "sub-member") => `/api/v1/integrations/yourspace/people/${subject}/org`;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function assertion(
  overrides: Record<string, unknown> = {},
  key = signer.privateKey,
  header: Record<string, unknown> = { alg: "EdDSA", typ: "yourtask-delegation+jwt" },
) {
  const now = Math.floor(Date.now() / 1000);
  const content = `${encode(header)}.${encode({
    iss: "yourspace",
    aud: "urn:yourtask:yourspace:profile-org",
    scope: "profile-org:read",
    sub: "sub-viewer",
    subject: "sub-member",
    iat: now,
    exp: now + 45,
    ...overrides,
  })}`;
  return `Bearer ${content}.${sign(null, Buffer.from(content), key).toString("base64url")}`;
}
let app: FastifyInstance;
beforeEach(async () => {
  app = await createTestApp({ yourSpaceDelegationPublicKey: publicKey });
  for (const id of ["viewer", "member", "outsider", "lead-only", "inactive", "test"]) {
    await app.db
      .prepare(
        `INSERT INTO users (id,yourspace_subject,name,is_test,deactivated_at,wip_limit,created_at,updated_at)
      VALUES (?, ?, ?, ?, ?, 4, 0, 0)`,
      )
      .run(id, `sub-${id}`, id, id === "test" ? 1 : 0, id === "inactive" ? 1 : null);
  }
  await app.db.prepare(`INSERT INTO users (id,name,created_at,updated_at) VALUES ('unlinked','unlinked',0,0)`).run();
  for (const [id, pm, isTest] of [
    ["managed", "viewer", 0],
    ["other", "outsider", 0],
    ["test-team", "viewer", 1],
  ] as const) {
    await app.db
      .prepare(`INSERT INTO feature_teams (id,name,pm_id,is_test,created_at,updated_at) VALUES (?,?,?,?,0,0)`)
      .run(id, id, pm, isTest);
  }
  for (const id of ["member", "inactive", "test", "unlinked"]) {
    await app.db
      .prepare("INSERT INTO feature_team_members (team_id,user_id,created_at) VALUES ('managed',?,0)")
      .run(id);
  }
  await app.db
    .prepare(
      "INSERT INTO feature_team_members (team_id,user_id,created_at) VALUES ('other','member',0),('test-team','outsider',0)",
    )
    .run();
  await app.db
    .prepare(`INSERT INTO guilds (id,name,lead_id,created_at,updated_at) VALUES ('well','well','viewer',0,0)`)
    .run();
  await app.db
    .prepare(
      "INSERT INTO guild_members (guild_id,user_id,created_at) VALUES ('well','lead-only',0),('well','member',0)",
    )
    .run();
});
afterEach(async () => {
  await app.close();
});
const request = (authorization = assertion(), subject = "sub-member") =>
  app.inject({
    url: endpoint(subject),
    headers: { authorization, "x-viewer-sub": "sub-outsider" },
  });

test("projects only visible groups and current PM membership, with no profile PII", async () => {
  const response = await request();
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.json()).toEqual({
    guilds: [{ id: "well", name: "well" }],
    teams: [{ id: "managed", name: "managed" }],
    wipLimit: 4,
    managesFeatureTeam: true,
  });
  const lead = await request(assertion({ subject: "sub-lead-only" }), "sub-lead-only");
  expect(lead.json()).toEqual({
    guilds: [{ id: "well", name: "well" }],
    teams: [],
    wipLimit: 4,
    managesFeatureTeam: false,
  });
  const self = await request(assertion({ subject: "sub-viewer" }), "sub-viewer");
  expect(self.json()).toMatchObject({ teams: [{ id: "managed", name: "managed" }], managesFeatureTeam: false });
  await app.db.prepare("UPDATE users SET wip_limit = NULL WHERE id = 'member'").run();
  expect((await request()).json().wipLimit).toBeNull();
});

test("membership removal and PM reassignment immediately revoke the PM flag", async () => {
  await app.db.prepare("DELETE FROM feature_team_members WHERE team_id = 'managed' AND user_id = 'member'").run();
  expect((await request()).json()).toMatchObject({ teams: [], managesFeatureTeam: false });
  await app.db
    .prepare("INSERT INTO feature_team_members (team_id,user_id,created_at) VALUES ('managed','member',0)")
    .run();
  await app.db.prepare("UPDATE feature_teams SET pm_id = 'outsider' WHERE id = 'managed'").run();
  expect((await request()).json()).toMatchObject({ teams: [], managesFeatureTeam: false });
  await app.db.prepare("DELETE FROM guild_members WHERE user_id = 'member'").run();
  expect((await request()).statusCode).toBe(404);
});

test("out-of-scope, test, inactive, unlinked and unavailable viewers share a hidden 404", async () => {
  for (const subject of ["sub-outsider", "sub-inactive", "sub-test", "unlinked", "missing"]) {
    const response = await request(assertion({ subject }), subject);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "not_found" });
    expect(response.headers["cache-control"]).toBe("no-store");
  }
  for (const sub of ["missing", "sub-inactive", "sub-test"]) {
    expect((await request(assertion({ sub }))).statusCode).toBe(404);
  }
});

test("active linked superadmin sees all target groups and WIP, without an implied PM relationship", async () => {
  await app.db.prepare("UPDATE users SET role = 'superadmin' WHERE id = 'viewer'").run();
  await app.db.prepare("UPDATE feature_teams SET pm_id = 'outsider' WHERE id = 'managed'").run();
  const member = await request();
  expect(member.statusCode).toBe(200);
  expect(member.json()).toEqual({
    guilds: [{ id: "well", name: "well" }],
    teams: [
      { id: "managed", name: "managed" },
      { id: "other", name: "other" },
    ],
    wipLimit: 4,
    managesFeatureTeam: false,
  });
  const outsider = await request(assertion({ subject: "sub-outsider" }), "sub-outsider");
  expect(outsider.statusCode).toBe(200);
  expect(outsider.json()).toMatchObject({
    teams: [
      { id: "managed", name: "managed" },
      { id: "other", name: "other" },
    ],
    managesFeatureTeam: false,
  });
  for (const subject of ["sub-inactive", "sub-test", "unlinked", "missing"]) {
    expect((await request(assertion({ subject }), subject)).statusCode).toBe(404);
  }
  await app.db.prepare("UPDATE users SET deactivated_at = 1 WHERE id = 'viewer'").run();
  expect((await request()).statusCode).toBe(404);
});

test("rejects wrong key, target, purpose, header, malformed and unbounded assertions", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const authorization of [
    "",
    "Bearer oidc-token",
    assertion({ iss: "yourdash" }),
    assertion({ aud: "urn:yourtask:yourdash:people" }),
    assertion({ scope: "people:read" }),
    assertion({ subject: "sub-outsider" }),
    assertion({ subject: null }),
    assertion({ sub: "" }),
    assertion({ exp: now - 1, iat: now - 46 }),
    assertion({ exp: now + 600 }),
    assertion({ iat: now + 30, exp: now + 60 }),
    assertion({}, otherSigner.privateKey),
    assertion({}, signer.privateKey, { alg: "EdDSA", typ: "JWT" }),
    assertion({}, signer.privateKey, { alg: "EdDSA", typ: "yourtask-delegation+jwt", jku: "https://bad.test" }),
    assertion() + ".extra",
  ]) {
    const response = await request(authorization);
    expect(response.statusCode).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");
  }
});

test("missing key disables the route and configuration validates a separate Ed25519 key", async () => {
  const disabled = await createTestApp();
  try {
    const response = await disabled.inject({ url: endpoint(), headers: { authorization: assertion() } });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
  } finally {
    await disabled.close();
  }
  expect(loadConfig({ NODE_ENV: "test", YOURTASK_YOURSPACE_DELEGATION_PUBLIC_KEY: publicKey })).toMatchObject({
    yourSpaceDelegationPublicKey: publicKey,
    yourDashDelegationPublicKey: "",
  });
  expect(() => loadConfig({ NODE_ENV: "test", YOURTASK_YOURSPACE_DELEGATION_PUBLIC_KEY: "invalid" })).toThrow(
    /YOURTASK_YOURSPACE_DELEGATION_PUBLIC_KEY/,
  );
});
