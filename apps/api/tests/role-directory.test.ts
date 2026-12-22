import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { RoleDirectory, RoleChange, ProfileRights } from "@yourtask/contracts";
import { starterRights } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client, pm: Client, user: Client, lead: Client;
let who: string, manager: string, leader: string;
const spaceId = "space-direction";
const root = "/api/v1/access/roles";
const write = async (client: Client, method: string, path: string, body?: unknown) =>
  client.request(method, path, body, await csrf(client));
const change = (userId: string, roleIds: string[], expected: string[] = [], space = spaceId): RoleChange => ({
  spaceId: space,
  userId,
  expected,
  roleIds,
});
const save = (client: Client, ...changes: RoleChange[]) => write(client, "PUT", root, { changes });
const directory = async (client: Client, space = spaceId) => {
  const res = await client.request("GET", root + "?spaceId=" + space);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<RoleDirectory>();
};
const createRole = (actor: Client, name: string, rights: ProfileRights) =>
  write(actor, "POST", root + "/profiles", { spaceId, name, rights });
const me = async (client: Client) => (await client.request("GET", "/api/v1/me")).json().user.id;
const oldGrant = (actor: Client, id: string, profileId: string, space: string | null = spaceId) =>
  write(actor, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id },
    profileId,
    place: { spaceId: space, branchKey: null, fieldKey: null, fieldValue: null },
  });
beforeEach(async () => {
  app = await createTestApp();
  // Each test starts with no direct working roles in the two sample workspaces.
  await app.db
    .prepare(
      "DELETE FROM access_grants WHERE is_test=1 AND profile_id='profile-member' AND space_id IN ('space-production','space-infrastructure')",
    )
    .run();
  admin = (await signIn(app, { login: "admin" })).user;
  user = (await signIn(app, { login: "ben" })).user;
  pm = (await signIn(app, { login: "anna" })).user;
  lead = (await signIn(app, { login: "vera" })).user;
  who = await me(user);
  manager = await me(pm);
  leader = await me(lead);
  // Vera is provisioned on first sign-in. Mark her synthetic like the other two fixture accounts.
  await app.db.prepare("UPDATE users SET is_test=1 WHERE id=?").run(leader);
});
afterEach(async () => app?.close());

test("one cross-space preview returns only the target's eligible spaces and preserves the reviewed assignments", async () => {
  const second = "space-infrastructure";
  const role = "profile-member";
  const preview = async (client: Client, id = leader) => client.request("GET", root + "/eligible?userId=" + id);
  expect((await save(admin, change(manager, ["profile-team-pm"]), change(leader, ["profile-reader"]))).statusCode).toBe(
    204,
  );
  expect((await preview(lead)).statusCode).toBe(403);
  const res = await preview(pm);
  expect(res.statusCode, res.body).toBe(200);
  const initial = res.json().items;
  expect(initial.map((i: { spaceId: string }) => i.spaceId)).not.toContain(second);
  expect(initial.find((item: { spaceId: string }) => item.spaceId === spaceId)).toEqual({
    spaceId,
    roleIds: ["profile-reader"],
    inheritedIds: [],
    assignableIds: expect.arrayContaining([role]),
  });
  const expected = ["profile-reader"];
  expect((await save(admin, change(manager, ["profile-team-pm"], [], second))).statusCode).toBe(204);
  expect(
    (await preview(pm))
      .json()
      .items.map((i: { spaceId: string }) => i.spaceId)
      .sort(),
  ).toEqual([...initial.map((i: { spaceId: string }) => i.spaceId), second].sort());
  expect((await preview(pm, manager)).json()).toEqual({ items: [] });
  expect((await save(admin, change(leader, ["profile-observer"], expected))).statusCode).toBe(204);
  const conflict = await save(pm, change(leader, [role], [], second), change(leader, [...expected, role], expected));
  expect(conflict.statusCode).toBe(409);
  expect((await directory(pm, second)).people.find((p) => p.id === leader)?.roleIds).toEqual([]);
});

test("people can hold multiple roles, lose one, and never inherit a different space's local profile", async () => {
  expect((await save(admin, change(leader, ["profile-guild-lead"]))).statusCode).toBe(204);
  const local = await createRole(lead, "QA", { view: ["all"], attach: ["all"] });
  expect(local.statusCode, local.body).toBe(201);
  const id = local.json().id;
  expect((await save(lead, change(manager, ["profile-team-pm"]))).statusCode).toBe(204);
  expect((await createRole(pm, "Forbidden", { view: ["all"] })).statusCode).toBe(403);
  const both = ["profile-observer", id];
  expect((await save(pm, change(who, both))).statusCode).toBe(204);
  expect((await directory(pm)).people.find((p) => p.id === who)?.rights).toEqual({
    view: ["all"],
    comment: ["all"],
    attach: ["all"],
  });
  expect((await save(pm, change(who, ["profile-member"]))).statusCode).toBe(409);
  expect((await save(pm, change(who, ["profile-observer"], both))).statusCode).toBe(204);
  expect((await directory(pm)).people.find((p) => p.id === who)?.rights).toEqual({ view: ["all"], comment: ["all"] });
  expect((await save(admin, change(who, [id], [], "space-infrastructure"))).statusCode).toBe(403);
  expect((await oldGrant(admin, who, id, "space-infrastructure")).statusCode).toBe(404);
  expect(
    (
      await save(
        pm,
        change(who, ["profile-member"], ["profile-observer"]),
        change(leader, ["profile-member"], ["profile-guild-lead"]),
      )
    ).statusCode,
  ).toBe(403);
  expect((await directory(pm)).people.find((p) => p.id === who)?.roleIds).toEqual(["profile-observer"]);
  expect((await save(pm, change(manager, [], ["profile-team-pm"]))).statusCode).toBe(403);
});

test("copies with the same permissions delegate identically; issuer provenance survives id changes", async () => {
  const copied = await write(admin, "POST", "/api/v1/access/profiles", {
    name: "Alternate manager",
    rights: starterRights("team_pm"),
  });
  expect(copied.statusCode, copied.body).toBe(201);
  expect((await oldGrant(admin, manager, copied.json().id)).statusCode).toBe(201);
  const observer = await oldGrant(pm, who, "profile-observer");
  expect(observer.statusCode, observer.body).toBe(201);
  expect(observer.json().id).not.toMatch(/^pm-/);
  await app.db.prepare("UPDATE access_grants SET id=? WHERE id=?").run("renamed-existing-grant", observer.json().id);
  expect((await write(pm, "DELETE", "/api/v1/access/grants/renamed-existing-grant")).statusCode).toBe(204);
  const reserved = await oldGrant(admin, who, "profile-observer");
  await app.db.prepare("UPDATE access_grants SET id=? WHERE id=?").run("pm-ordinary-identifier", reserved.json().id);
  expect((await write(pm, "DELETE", "/api/v1/access/grants/pm-ordinary-identifier")).statusCode).toBe(403);
  expect((await save(pm, change(who, [], ["profile-observer"]))).statusCode).toBe(403);
});

test("only system administrators can add and revoke application administrators", async () => {
  const action = (client: Client, userId: string, enabled: boolean, expected = !enabled) =>
    write(client, "PUT", root + "/administrator", { userId, enabled, expected });
  expect((await action(admin, await me(admin), true)).statusCode).toBe(403);
  expect((await action(admin, manager, true)).statusCode).toBe(204);
  expect((await action(admin, manager, true)).statusCode).toBe(409);
  expect((await action(pm, who, true)).statusCode).toBe(403);
  expect((await directory(admin)).people.find((p) => p.id === manager)).toMatchObject({
    administrator: true,
    canAssignAdministrator: true,
  });
  expect((await pm.request("GET", "/api/v1/me")).json()).toMatchObject({
    canAdminister: true,
    user: { role: "member" },
  });
  expect((await action(admin, manager, false)).statusCode).toBe(204);
  expect((await pm.request("GET", "/api/v1/me")).json().canAdminister).toBe(false);
  expect((await pm.request("GET", root + "?spaceId=" + spaceId)).statusCode).toBe(403);
});

test("application admin manages ordinary spaces and leads, cannot assign system privileges or override protected spaces", async () => {
  expect((await oldGrant(admin, manager, "profile-administrator", null)).statusCode).toBe(201);
  expect(
    (
      await save(
        pm,
        change(leader, ["profile-guild-lead"]),
        change(leader, ["profile-guild-lead"], [], "space-production"),
      )
    ).statusCode,
  ).toBe(204);
  expect((await oldGrant(pm, who, "profile-administrator", null)).statusCode).toBe(403);
  expect((await save(pm, change(who, ["profile-superadmin"]))).statusCode).toBe(403);
  expect((await oldGrant(lead, who, "profile-guild-lead")).statusCode).toBe(403);
  expect((await write(pm, "PUT", root + "/policy", { spaceId, policy: "direct" })).statusCode).toBe(403);
  expect((await write(admin, "PUT", root + "/policy", { spaceId, policy: "direct" })).statusCode).toBe(204);
  expect((await pm.request("GET", root + "?spaceId=" + spaceId)).statusCode).toBe(403);
  expect((await save(admin, change(who, ["profile-member"]))).statusCode).toBe(204);
  expect((await user.request("GET", "/api/v1/spaces")).json().items.some((s: { id: string }) => s.id === spaceId)).toBe(
    true,
  );
  expect((await write(admin, "PUT", root + "/policy", { spaceId, policy: "pm" })).statusCode).toBe(204);
  expect((await user.request("GET", "/api/v1/spaces")).json().items.some((s: { id: string }) => s.id === spaceId)).toBe(
    false,
  );
  expect((await save(admin, change(who, ["profile-team-pm"]))).statusCode).toBe(204);
  const protectedPm = (await directory(admin)).people.find((p) => p.id === who)!;
  expect(protectedPm.roleIds).toEqual(["profile-team-pm"]);
  expect(protectedPm.rights.delegate).toBeUndefined();
  expect(protectedPm.rights.edit).toEqual(["managed_team"]);
  expect((await user.request("GET", root + "?spaceId=" + spaceId)).statusCode).toBe(403);
  const spaces = (await user.request("GET", "/api/v1/spaces")).json<{
    items: { id: string; rights: string[]; canDelegate?: boolean }[];
  }>();
  const restricted = spaces.items.find((it) => it.id === spaceId)!;
  expect(restricted.canDelegate).toBeUndefined();
  expect(restricted.rights).not.toContain("delegate");
  expect((await user.request("GET", "/api/v1/spaces")).json().items.some((s: { id: string }) => s.id === spaceId)).toBe(
    true,
  );
});

test("only members and above can create, edit, archive, attach and move via status", async () => {
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json().items;
  const input = { spaceId, typeId: types.find((t: { key: string }) => t.key === "story").id, title: "Test issue" };
  const created = await write(admin, "POST", "/api/v1/tickets", input);
  expect(created.statusCode, created.body).toBe(201);
  const path = "/api/v1/tickets/" + created.json().key;
  const upload = () => write(user, "POST", path + "/uploads", { name: "sample.txt", size: 5 });
  const perms = async () => (await user.request("GET", path)).json().permissions;
  expect((await save(admin, change(who, ["profile-observer"]))).statusCode).toBe(204);
  expect(await perms()).toMatchObject({ comment: true, attach: false, status: false });
  expect((await upload()).statusCode).toBe(403);
  expect((await write(user, "POST", "/api/v1/tickets", input)).statusCode).toBe(403);
  expect((await write(user, "PATCH", path, { version: created.json().version, title: "Changed" })).statusCode).toBe(
    403,
  );
  expect((await save(admin, change(who, ["profile-member"], ["profile-observer"]))).statusCode).toBe(204);
  expect(await perms()).toMatchObject({
    comment: true,
    attach: true,
    status: true,
    edit: true,
    archive: true,
    move: false,
    create: true,
  });
  expect((await upload()).statusCode).toBe(201);
  expect((await write(user, "POST", "/api/v1/tickets", input)).statusCode).toBe(201);
  expect((await write(user, "PATCH", path, { version: created.json().version, title: "Changed" })).statusCode).toBe(
    200,
  );
});

test("a PM checks effective actions in the selected space, with no view-as session or hidden-card details", async () => {
  expect((await save(admin, change(manager, ["profile-team-pm"]), change(who, ["profile-observer"]))).statusCode).toBe(
    204,
  );
  const issue = await write(admin, "POST", "/api/v1/tickets", {
    spaceId,
    typeId: "type-task",
    title: "Permission check",
  });
  expect(issue.statusCode, issue.body).toBe(201);
  const { key, version } = issue.json();
  const explain = (actor: Client, right: string, project = spaceId, number = key) =>
    actor.request(
      "GET",
      "/api/v1/access/explain?" + new URLSearchParams({ spaceId: project, userId: who, key: number, right }),
    );
  const comment = await explain(pm, "comment");
  expect(comment.statusCode, comment.body).toBe(200);
  expect(comment.json()).toMatchObject({ allowed: true, level: "full", grants: [], roleNames: ["Наблюдатель"] });
  expect((await explain(pm, "attach")).json()).toMatchObject({ allowed: false, roleNames: [], reasons: ["noGrant"] });
  expect((await explain(user, "attach")).statusCode).toBe(403);
  expect((await explain(pm, "view", "space-infrastructure")).statusCode).toBe(403);
  expect(await me(pm)).toBe(manager);
  const outside = await write(admin, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Not this space",
  });
  expect((await explain(pm, "view", spaceId, outside.json().key)).statusCode).toBe(404);
  expect(
    (await write(admin, "PUT", "/api/v1/tickets/" + key + "/visibility", { version, visibility: "hidden" })).statusCode,
  ).toBe(200);
  expect((await explain(pm, "view")).statusCode).toBe(404);
});

test("roles can lose an action without erasing any existing grants, built-in profiles stay read-only", async () => {
  const draft = { name: "Playtest", rights: { view: ["all"], attach: ["all"] } };
  const role = await createRole(admin, draft.name, { view: ["all"], attach: ["all"] });
  expect(role.statusCode).toBe(201);
  const { id } = role.json();
  expect((await save(admin, change(who, [id]))).statusCode).toBe(204);
  const update = () =>
    write(admin, "PATCH", root + "/profiles/" + id, {
      spaceId,
      expected: draft,
      name: draft.name,
      rights: { view: ["all"] },
    });
  expect((await update()).statusCode).toBe(204);
  expect((await update()).statusCode).toBe(409);
  expect((await directory(admin)).people.find((p) => p.id === who)).toMatchObject({
    roleIds: [id],
    rights: { view: ["all"] },
  });
  expect(
    (await write(admin, "PATCH", "/api/v1/access/profiles/profile-member", { rights: { edit: ["all"] } })).statusCode,
  ).toBe(409);
  expect((await directory(admin)).roles.find((r) => r.id === "profile-member")?.rights).toEqual(
    starterRights("member"),
  );
});

test("removing a direct role preserves the same role inherited from an automatic assignment", async () => {
  const space = "space-production";
  const team = await write(admin, "POST", "/api/v1/feature-teams", { name: "Inherited access", memberIds: [manager] });
  expect(team.statusCode).toBe(201);
  const shared = await write(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "team", id: team.json().id },
    profileId: "profile-member",
    place: { spaceId: space, branchKey: null, fieldKey: null, fieldValue: null },
  });
  expect(shared.statusCode).toBe(201);
  expect((await save(admin, change(manager, ["profile-member"], [], space))).statusCode).toBe(204);
  const person = async () => (await directory(admin, space)).people.find((p) => p.id === manager);
  expect(await person()).toMatchObject({ roleIds: ["profile-member"], inheritedIds: ["profile-member"] });
  expect((await save(admin, change(manager, [], ["profile-member"], space))).statusCode).toBe(204);
  expect(await person()).toMatchObject({
    roleIds: [],
    inheritedIds: ["profile-member"],
    rights: starterRights("member"),
  });
});

test("an absence does not confer editing privileges on a person with a read-only role", async () => {
  expect((await save(admin, change(who, ["profile-reader"]))).statusCode).toBe(204);
  const issue = await write(admin, "POST", "/api/v1/tickets", {
    spaceId,
    typeId: "type-absence",
    title: "Vacation",
    startDate: "2026-11-18",
    endDate: "2026-11-22",
    people: { assigneeIds: [who] },
  });
  expect(issue.statusCode, issue.body).toBe(201);
  const { key, version } = issue.json();
  const path = "/api/v1/tickets/" + key;
  expect((await user.request("GET", path)).json().permissions).toMatchObject({
    edit: false,
    status: false,
    dates: false,
    comment: false,
    attach: false,
  });
  expect((await write(user, "PATCH", path, { version, endDate: "2026-11-23" })).statusCode).toBe(403);
});

test("create and assign is atomic, including when a stale selection or hierarchy blocks the grant", async () => {
  expect((await save(admin, change(leader, ["profile-guild-lead"]))).statusCode).toBe(204);
  const design = (recipient: string, expected: string[]) =>
    write(lead, "POST", root + "/profiles", {
      name: "Обработка обращений",
      spaceId,
      rights: { view: ["all"], comment: ["all"], edit: ["all"] },
      assignTo: { userId: recipient, expected },
    });
  expect((await design(leader, ["profile-guild-lead"])).statusCode).toBe(403);
  expect((await design(who, ["profile-reader"])).statusCode).toBe(409);
  expect((await directory(lead)).roles.some((r) => r.name === "Обработка обращений")).toBe(false);
  const result = await design(who, []);
  expect(result.statusCode, result.body).toBe(201);
  expect((await directory(lead)).people.find((p) => p.id === who)).toMatchObject({
    roleIds: [result.json().id],
    rights: { view: ["all"], comment: ["all"], edit: ["all"] },
  });
});

test("a role suggestion is not appropriate for an archived or visibility-restricted card", async () => {
  const created = await write(admin, "POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title: "Restricted" });
  const { key, id } = created.json();
  expect((await save(admin, change(manager, ["profile-team-pm"]), change(who, ["profile-observer"]))).statusCode).toBe(
    204,
  );
  const check = async () =>
    (
      await pm.request(
        "GET",
        "/api/v1/access/explain?" + new URLSearchParams({ spaceId, userId: who, key, right: "status" }),
      )
    ).json();
  expect(await check()).toMatchObject({ allowed: false, suggestRole: true });
  await app.db.prepare("UPDATE tickets SET archived_at=?,archive_reason=? WHERE id=?").run(Date.now(), "done", id);
  expect(await check()).toMatchObject({ allowed: false, suggestRole: false, reasons: ["archived"] });
  expect((await save(admin, change(who, ["profile-member"], ["profile-observer"]))).statusCode).toBe(204);
  expect(await check()).toMatchObject({ allowed: false, suggestRole: false, reasons: ["archived"] });
  expect((await user.request("GET", "/api/v1/tickets/" + key)).json().permissions.status).toBe(false);
});

test("the built-in role and a preserved custom profile with its former key remain distinguishable", async () => {
  await app.db
    .prepare("UPDATE access_profiles SET key='system:reader:collision' WHERE is_system=1 AND key='reader'")
    .run();
  await app.db
    .prepare(
      "INSERT INTO access_profiles (id,key,name,rights,created_at,updated_at,is_system) VALUES('custom','reader','My branch reader','{}',1,1,0)",
    )
    .run();
  const data = await directory(admin);
  expect(data.roles.find((r) => r.id === "custom")).toMatchObject({
    system: false,
    custom: false,
    key: "reader",
    name: "My branch reader",
  });
  expect(data.roles.find((r) => r.id === "profile-reader")).toMatchObject({
    system: true,
    custom: false,
    key: "reader",
    name: "Читатель",
  });
});

test("PM claims one visible unassigned card into a managed team only, with per-space revocation and no implicit edit", async () => {
  const makeTeam = async (name: string, fields: object) => {
    const res = await write(admin, "POST", "/api/v1/feature-teams", { name, ...fields });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  const ours = await makeTeam("Delivery", { pmId: manager });
  const other = await makeTeam("Infrastructure", { memberIds: [manager] });
  expect(
    (await save(admin, change(manager, ["profile-team-pm"]), change(leader, ["profile-guild-lead"]))).statusCode,
  ).toBe(204);
  const input = { spaceId, typeId: "type-task", title: "Unassigned" };
  const created = await write(admin, "POST", "/api/v1/tickets", input);
  expect(created.statusCode, created.body).toBe(201);
  const path = "/api/v1/tickets/" + created.json().key;
  const read = async () => (await pm.request("GET", path)).json();
  const version = created.json().version;
  const claim = (team: string, otherFields: object = {}) =>
    write(pm, "PATCH", path, { version, values: { team }, ...otherFields });
  const toggle = (actor: Client, enabled: boolean) =>
    write(actor, "PUT", root + "/pm-claim", { spaceId, expected: !enabled, enabled });
  expect((await directory(lead)).pmClaimUnassigned).toBe(true);
  expect((await read()).permissions).toMatchObject({ edit: false, assign: false, archive: false, firstTeam: [ours] });
  expect((await claim(other)).statusCode).toBe(403);
  expect((await claim(ours, { title: "Changed too early" })).statusCode).toBe(403);
  expect((await toggle(pm, false)).statusCode).toBe(403);
  expect((await toggle(lead, false)).statusCode).toBe(204);
  expect((await toggle(admin, false)).statusCode).toBe(409);
  expect((await directory(pm)).pmClaimUnassigned).toBe(false);
  expect((await directory(admin, "space-production")).pmClaimUnassigned).toBe(true);
  expect((await read()).permissions.firstTeam).toBeUndefined();
  expect((await claim(ours)).statusCode).toBe(403);
  expect((await toggle(admin, true)).statusCode).toBe(204);
  const saved = await claim(ours);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toMatchObject({
    title: input.title,
    values: { team: ours },
    people: { assignees: [] },
    permissions: { edit: true, assign: true, archive: true },
  });
  expect((await toggle(lead, false)).statusCode).toBe(204);
  expect((await read()).values.team).toBe(ours);
  expect((await write(pm, "PATCH", path, { version: saved.json().version, values: { team: other } })).statusCode).toBe(
    403,
  );
  const owned = await write(pm, "POST", "/api/v1/tickets", { ...input, title: "PM created" });
  expect(owned.statusCode, owned.body).toBe(201);
  expect(owned.json().values.team).toBe(ours);
  const transferred = await write(admin, "PATCH", path, { version: saved.json().version, values: { team: other } });
  expect(transferred.statusCode, transferred.body).toBe(200);
  expect((await read()).permissions).toMatchObject({
    edit: false,
    assign: false,
    status: false,
    trash: false,
    archive: false,
  });
  expect((await write(pm, "PATCH", path, { version: transferred.json().version, title: "Foreign" })).statusCode).toBe(
    403,
  );
});

test("Directorate only accepts personal grants from the system superadmin, including for an application administrator", async () => {
  expect(
    (await write(admin, "PUT", root + "/administrator", { userId: manager, expected: false, enabled: true }))
      .statusCode,
  ).toBe(204);
  expect((await write(admin, "PUT", root + "/policy", { spaceId, policy: "direct" })).statusCode).toBe(204);
  const result = await write(admin, "POST", "/api/v1/tickets", {
    spaceId,
    typeId: "type-story",
    title: "Directorate item",
  });
  expect(result.statusCode, result.body).toBe(201);
  const path = "/api/v1/tickets/" + result.json().key;
  expect((await pm.request("GET", path)).statusCode).toBe(404);
  expect((await save(pm, change(who, ["profile-reader"]))).statusCode).toBe(403);
  const broad = await write(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "everyone", id: null },
    place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
    profileId: "profile-reader",
  });
  expect(broad.statusCode).toBe(403);
  expect((await save(admin, change(manager, ["profile-observer"]))).statusCode).toBe(204);
  const seen = await pm.request("GET", path);
  expect(seen.statusCode, seen.body).toBe(200);
  expect(seen.json().permissions).toMatchObject({ comment: true, edit: false, archive: false });
  expect((await pm.request("GET", root + "?spaceId=" + spaceId)).statusCode).toBe(403);
  expect((await save(pm, change(who, ["profile-member"]))).statusCode).toBe(403);
  expect((await save(admin, change(manager, [], ["profile-observer"]))).statusCode).toBe(204);
  expect((await pm.request("GET", path)).statusCode).toBe(404);
});
