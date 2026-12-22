import { revokeManagement } from "./role-fixtures.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  RoleDirectory,
  AccessGrantInput,
  AccessGrant,
  AccessProfile,
  Me,
  Space,
  Ticket,
  TicketType,
} from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let anna: Client;
let ben: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  ben = (await signIn(app, { login: "ben" })).user;
});
afterEach(async () => app?.close());
const write = async (client: Client, method: string, url: string, body?: unknown) =>
  client.request(method, url, body, await csrf(client));
const place = (spaceId: string | null): AccessGrantInput["place"] => ({
  spaceId,
  branchKey: null,
  fieldKey: null,
  fieldValue: null,
});

async function fixtures() {
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>().items;
  const space = spaces.find((s) => s.slug === "production")!;
  const other = spaces.find((s) => s.slug === "test")!;
  const annaId = (await anna.request("GET", "/api/v1/me")).json<Me>().user.id;
  const benId = (await ben.request("GET", "/api/v1/me")).json<Me>().user.id;
  const input = (spaceId: string | null, profileId: string, id = benId) => ({
    subject: { kind: "person", id },
    place: place(spaceId),
    profileId,
  });
  return { space, other, annaId, input };
}

test("reserved superadmin grants are rejected without changing existing grants or global role", async () => {
  const { space, input } = await fixtures();
  const before = (await admin.request("GET", "/api/v1/access/grants")).json();
  for (const id of [null, space.id]) {
    const response = await write(admin, "POST", "/api/v1/access/grants", input(id, "profile-superadmin"));
    expect(response.statusCode).toBe(400);
    expect(response.json().detail).toContain("SSO with MFA");
  }
  expect((await admin.request("GET", "/api/v1/access/grants")).json()).toEqual(before);
  expect((await ben.request("GET", "/api/v1/me")).json<Me>().user.role).toBe("member");
  expect((await admin.request("GET", "/api/v1/me")).json<Me>().user.role).toBe("superadmin");
});

test("space admin lists, creates and revokes normal grants only in their space", async () => {
  const { space, other, annaId, input } = await fixtures();
  expect(
    (await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-space-admin", annaId))).statusCode,
  ).toBe(201);
  const foreign = await write(admin, "POST", "/api/v1/access/grants", input(other.id, "profile-observer"));
  expect(foreign.statusCode).toBe(201);
  const grant = await write(anna, "POST", "/api/v1/access/grants", input(space.id, "profile-member"));
  expect(grant.statusCode, grant.body).toBe(201);
  const list = await anna.request("GET", `/api/v1/access/grants?spaceId=${space.id}`);
  expect(list.statusCode).toBe(200);
  expect(list.json().assignableProfileIds).toContain("profile-member");
  expect(list.json().assignableProfileIds).not.toContain("profile-superadmin");
  expect(list.json<{ items: AccessGrant[] }>().items.map((g) => g.id)).toContain(grant.json().id);
  expect(list.json<{ items: AccessGrant[] }>().items.map((g) => g.id)).not.toContain(foreign.json().id);
  expect((await anna.request("GET", "/api/v1/access/grants")).statusCode).toBe(403);
  expect((await write(anna, "POST", "/api/v1/access/grants", input(null, "profile-member"))).statusCode).toBe(403);
  // Production admin cannot grant rights in a different non-admin space.
  const extra = await write(admin, "POST", "/api/v1/spaces", { name: "Other", slug: "other" });
  expect(extra.statusCode).toBe(201);
  expect(
    (await write(anna, "POST", "/api/v1/access/grants", input(extra.json().id, "profile-member"))).statusCode,
  ).toBe(403);
  const foreignExtra = await write(admin, "POST", "/api/v1/access/grants", input(extra.json().id, "profile-observer"));
  expect((await write(anna, "DELETE", `/api/v1/access/grants/${foreignExtra.json().id}`)).statusCode).toBe(403);
  const custom = await write(admin, "POST", "/api/v1/access/profiles", {
    name: "Global org",
    rights: { org: ["all"] },
  });
  expect(
    (await write(anna, "POST", "/api/v1/access/grants", input(space.id, custom.json<AccessProfile>().id))).statusCode,
  ).toBe(403);
  expect((await write(anna, "DELETE", `/api/v1/access/grants/${grant.json().id}`)).statusCode).toBe(204);
});

test("team PMs delegate only personal member and observer grants within their space", async () => {
  const { space, annaId, input } = await fixtures();
  const benId = (await ben.request("GET", "/api/v1/me")).json<Me>().user.id;
  const vera = (await signIn(app, { login: "vera" })).user;
  const veraId = (await vera.request("GET", "/api/v1/me")).json<Me>().user.id;
  const pmAnna = await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-team-pm", annaId));
  const pmBen = await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-team-pm", benId));
  expect(pmAnna.statusCode).toBe(201);
  expect(pmBen.statusCode).toBe(201);
  const adminGrant = await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-observer", annaId));
  expect(adminGrant.statusCode).toBe(201);
  const spaces = (await anna.request("GET", "/api/v1/spaces")).json<{ items: (Space & { canDelegate: boolean })[] }>();
  expect(spaces.items.find((item) => item.id === space.id)?.canDelegate).toBe(true);
  const member = await write(anna, "POST", "/api/v1/access/grants", input(space.id, "profile-member", veraId));
  const observer = await write(ben, "POST", "/api/v1/access/grants", input(space.id, "profile-observer", veraId));
  expect(member.statusCode, member.body).toBe(201);
  expect(observer.statusCode, observer.body).toBe(201);
  const list = await anna.request("GET", `/api/v1/access/grants?spaceId=${space.id}`);
  expect(list.statusCode, list.body).toBe(200);
  const body = list.json<{ pmLimited: boolean; items: AccessGrant[]; assignableProfileIds: string[] }>();
  expect(body.pmLimited).toBe(true);
  expect(body.items.map((g) => g.id).sort()).toEqual([member.json().id, observer.json().id].sort());
  expect(body.assignableProfileIds).toContain("profile-member");
  expect(body.assignableProfileIds).toContain("profile-observer");
  expect(
    body.assignableProfileIds.every((id) =>
      ["profile-member", "profile-observer", "profile-taiga-read", "profile-reader"].includes(id),
    ),
  ).toBe(true);
  if (body.assignableProfileIds.includes("profile-taiga-read")) {
    expect(
      (await write(anna, "POST", "/api/v1/access/grants", input(space.id, "profile-taiga-read", veraId))).statusCode,
    ).toBe(201);
  }
  expect((await write(anna, "DELETE", `/api/v1/access/grants/${adminGrant.json().id}`)).statusCode).toBe(403);
  expect((await write(anna, "DELETE", `/api/v1/access/grants/${observer.json().id}`)).statusCode).toBe(204);
  expect((await write(admin, "DELETE", `/api/v1/access/grants/${pmAnna.json().id}`)).statusCode).toBe(204);
  expect((await anna.request("GET", `/api/v1/access/grants?spaceId=${space.id}`)).statusCode).toBe(403);
  expect((await write(anna, "DELETE", `/api/v1/access/grants/${member.json().id}`)).statusCode).toBe(403);
  expect(
    (await write(anna, "POST", "/api/v1/access/grants", input(space.id, "profile-member", veraId))).statusCode,
  ).toBe(403);
});

test("team PM delegation rejects other profiles, subjects and scopes", async () => {
  const { space, annaId, input } = await fixtures();
  const pm = await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-team-pm", annaId));
  expect(pm.statusCode).toBe(201);
  const other = await write(admin, "POST", "/api/v1/spaces", { name: "PM foreign", slug: "pm-foreign" });
  expect(other.statusCode).toBe(201);
  const team = await write(admin, "POST", "/api/v1/feature-teams", { name: "PM restricted" });
  expect(team.statusCode).toBe(201);
  const ticket = await write(admin, "POST", "/api/v1/tickets", {
    spaceId: space.id,
    typeId: "type-task",
    title: "PM branch",
  });
  expect(ticket.statusCode, ticket.body).toBe(201);
  const base = input(space.id, "profile-member");
  const attempts = [
    input(space.id, "profile-team-pm"),
    input(space.id, "profile-space-admin"),
    { ...base, subject: { kind: "everyone", id: null } },
    { ...base, place: { ...place(space.id), branchKey: ticket.json().key } },
    { ...base, place: { ...place(space.id), fieldKey: "team", fieldValue: team.json().id } },
    input(null, "profile-member"),
    input(other.json().id, "profile-member"),
  ];
  for (const payload of attempts) {
    const response = await write(anna, "POST", "/api/v1/access/grants", payload);
    expect(response.statusCode, response.body).toBe(403);
  }
  expect((await anna.request("GET", "/api/v1/access/grants")).statusCode).toBe(403);
  expect((await anna.request("GET", `/api/v1/access/grants?spaceId=${other.json().id}`)).statusCode).toBe(403);
});

test("restricted and global PM grants do not authorize space delegation", async () => {
  const { space, annaId, input } = await fixtures();
  const team = await write(admin, "POST", "/api/v1/feature-teams", { name: "PM scope" });
  const ticket = await write(admin, "POST", "/api/v1/tickets", {
    spaceId: space.id,
    typeId: "type-task",
    title: "PM limited scope",
  });
  expect(team.statusCode).toBe(201);
  expect(ticket.statusCode).toBe(201);
  const scopes = [
    place(null),
    { ...place(space.id), branchKey: ticket.json().key },
    { ...place(space.id), fieldKey: "team", fieldValue: team.json().id },
  ];
  for (const scope of scopes) {
    const grant = await write(admin, "POST", "/api/v1/access/grants", {
      ...input(space.id, "profile-team-pm", annaId),
      place: scope,
    });
    expect(grant.statusCode, grant.body).toBe(201);
    expect((await anna.request("GET", `/api/v1/access/grants?spaceId=${space.id}`)).statusCode).toBe(403);
    expect((await write(anna, "POST", "/api/v1/access/grants", input(space.id, "profile-member"))).statusCode).toBe(
      403,
    );
    expect((await write(admin, "DELETE", `/api/v1/access/grants/${grant.json().id}`)).statusCode).toBe(204);
  }
});

test("branch- and dimension-restricted rights cannot manage the whole space", async () => {
  // Isolate scoped edit rights from the full member role in the sample data.
  await app.db
    .prepare(
      "UPDATE access_grants SET profile_id='profile-reader' WHERE space_id='space-production' AND profile_id='profile-member' AND is_test=1",
    )
    .run();
  // Isolate scoped grants from the independent seeded PM delegation.
  const { space, annaId, input } = await fixtures();
  await revokeManagement(
    admin,
    (await ben.request("GET", "/api/v1/me")).json<Me>().user.id,
    "profile-team-pm",
    space.id,
  );
  const team = await write(admin, "POST", "/api/v1/feature-teams", { name: "Restricted team" });
  expect(team.statusCode, team.body).toBe(201);
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>().items;
  const typeId = types.find((type) => type.key === "story")!.id;
  const create = async (title: string, values = {}, parentKey?: string) => {
    const response = await write(admin, "POST", "/api/v1/tickets", {
      spaceId: space.id,
      typeId,
      title,
      ...(parentKey ? { parentKey } : {}),
    });
    expect(response.statusCode, response.body).toBe(201);
    const ticket = response.json<Ticket>();
    if (!Object.keys(values).length) return ticket;
    const updated = await write(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      values,
    });
    expect(updated.statusCode, updated.body).toBe(200);
    return updated.json<Ticket>();
  };
  const branch = await create("Restricted branch", { team: team.json().id });
  const child = await create("Restricted descendant", { team: team.json().id }, branch.key);
  const outside = await create("Outside grant");
  const profile = await write(admin, "POST", "/api/v1/access/profiles", {
    name: "Restricted grant",
    rights: {
      grant: ["all"],
      configure: ["all"],
      export: ["all"],
      wip_override: ["all"],
      edit: ["all"],
      bulk: ["all"],
    },
  });
  expect(profile.statusCode, profile.body).toBe(201);
  const fieldGrant = input(null, profile.json().id);
  fieldGrant.place = { ...place(null), fieldKey: "team", fieldValue: team.json().id };
  expect((await write(admin, "POST", "/api/v1/access/grants", fieldGrant)).statusCode).toBe(201);
  const branchGrant = input(space.id, profile.json().id, annaId);
  branchGrant.place = { ...place(space.id), branchKey: branch.key };
  const branchResponse = await write(admin, "POST", "/api/v1/access/grants", branchGrant);
  expect(branchResponse.statusCode).toBe(201);
  const roleList = async () =>
    (await admin.request("GET", "/api/v1/access/roles?spaceId=" + space.id)).json<RoleDirectory>();
  const roster = await roleList();
  const actor = roster.people.find((p) => p.id === annaId)!;
  expect(actor.scoped).toEqual([
    {
      grantId: branchResponse.json().id,
      roleId: profile.json().id,
      personal: true,
      canRevoke: true,
      branchKey: branch.key,
      fieldKey: null,
      fieldValueName: null,
    },
  ]);
  expect(actor.rights.edit).toBeUndefined();
  expect(actor.roleIds).not.toContain(profile.json().id);
  const holder = roster.people.find((p) => p.id === fieldGrant.subject.id)!;
  expect(holder.scoped).toEqual([
    expect.objectContaining({
      roleId: profile.json().id,
      personal: true,
      global: true,
      canRevoke: false,
      fieldKey: "team",
      fieldValueName: "Restricted team",
    }),
  ]);
  expect(roster.roles.find((r) => r.id === profile.json().id)?.count).toBe(2);

  for (const client of [ben, anna]) {
    const spaces = (await client.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>().items;
    const entry = spaces.find((item) => item.id === space.id);
    expect(entry).toBeDefined();
    for (const right of ["grant", "configure", "export", "wip_override", "bulk"]) {
      expect(entry!.rights).not.toContain(right);
    }
    expect(entry!.role).not.toBe("owner");
    expect((await client.request("GET", `/api/v1/access/grants?spaceId=${space.id}`)).statusCode).toBe(403);
    expect((await client.request("GET", `/api/v1/spaces/${space.id}/export`)).statusCode).toBe(403);
    expect((await write(client, "POST", "/api/v1/access/grants", input(space.id, "profile-member"))).statusCode).toBe(
      403,
    );
    expect((await write(client, "PUT", "/api/v1/wip/mode", { spaceId: space.id, mode: "block" })).statusCode).toBe(403);
    for (const ticket of [branch, child]) {
      const response = await client.request("GET", `/api/v1/tickets/${ticket.key}`);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<Ticket>().permissions).toMatchObject({ edit: true, export: true, bulk: true });
    }
    const bulk = await write(client, "POST", "/api/v1/tickets/bulk", {
      keys: [branch.key, child.key],
      priority: "high",
    });
    expect(bulk.statusCode, bulk.body).toBe(200);
    const deniedBulk = await write(client, "POST", "/api/v1/tickets/bulk", {
      keys: [branch.key, child.key, outside.key],
      priority: "low",
    });
    expect(deniedBulk.statusCode, deniedBulk.body).toBe(403);
    expect((await client.request("GET", `/api/v1/tickets/${branch.key}`)).json<Ticket>().priority).toBe("high");
    const response = await client.request("GET", `/api/v1/tickets/${outside.key}`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<Ticket>().permissions).toMatchObject({ edit: false, export: false, bulk: false });
  }
  expect((await write(admin, "DELETE", "/api/v1/access/grants/" + branchResponse.json().id)).statusCode).toBe(204);
  expect((await roleList()).people.find((p) => p.id === annaId)?.scoped).toBeUndefined();
  expect((await anna.request("GET", "/api/v1/tickets/" + child.key)).json<Ticket>().permissions.edit).toBe(false);
  expect((await ben.request("GET", "/api/v1/tickets/" + child.key)).json<Ticket>().permissions.edit).toBe(true);
});

test("space administrator requires exactly one whole space", async () => {
  const { space, input } = await fixtures();
  for (const scope of [place(null), { ...place(space.id), fieldKey: "team", fieldValue: "example" }]) {
    const response = await write(admin, "POST", "/api/v1/access/grants", {
      ...input(space.id, "profile-space-admin"),
      place: scope,
    });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().detail).toContain("one whole space");
  }
});

test("restricted space stays invisible under a global grant", async () => {
  const { space, input } = await fixtures();
  const res = await write(admin, "POST", "/api/v1/access/grants", input(null, "profile-member"));
  expect(res.statusCode).toBe(201);
  expect(
    (await write(admin, "PUT", "/api/v1/access/roles/policy", { spaceId: space.id, policy: "direct" })).statusCode,
  ).toBe(204);
  const { accessService } = await import("../src/access/service.js");
  const access = accessService(app.db);
  const user = { ...(await ben.request("GET", "/api/v1/me")).json<Me>().user, isTest: true } as Parameters<
    typeof access.context
  >[0];
  expect(await access.visibleSpaceIds(user)).not.toBe("all");
  expect(await access.visibleSpaceIds(user)).not.toContain(space.id);
  expect((await access.spaceRights(user, space.id)).size).toBe(0);
  expect(await access.visibleSpaceIds({ ...user, role: "superadmin" })).toBe("all");
});

test("protected spaces accept only explicit superadmin-issued personal grants and Core only PMs", async () => {
  await app.close();
  const old = process.env.YOURTASK_SUPERADMIN_SPACE_IDS,
    pm = process.env.YOURTASK_PM_SPACE_IDS;
  process.env.YOURTASK_SUPERADMIN_SPACE_IDS = "space-production";
  process.env.YOURTASK_PM_SPACE_IDS = "space-core";
  try {
    app = await createTestApp();
    admin = (await signIn(app, { login: "admin" })).user;
    anna = (await signIn(app, { login: "anna" })).user;
    ben = (await signIn(app, { login: "ben" })).user;
    const { space, input } = await fixtures();
    const list = async () =>
      (await ben.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>().items.map((s) => s.id);
    expect(await list()).not.toContain(space.id);
    const grant = await write(admin, "POST", "/api/v1/access/grants", input(space.id, "profile-space-admin"));
    expect(grant.statusCode, grant.body).toBe(201);
    expect(await list()).toContain(space.id);
    expect((await write(ben, "POST", "/api/v1/access/grants", input(space.id, "profile-member"))).statusCode).toBe(403);
    expect((await write(admin, "DELETE", "/api/v1/access/grants/" + grant.json().id)).statusCode).toBe(204);
    expect(await list()).not.toContain(space.id);
    expect(
      (await write(admin, "POST", "/api/v1/access/grants", input("space-core", "profile-member"))).statusCode,
    ).toBe(403);
    expect(
      (await write(admin, "POST", "/api/v1/access/grants", input("space-core", "profile-team-pm"))).statusCode,
    ).toBe(201);
    expect(await list()).toContain("space-core");
  } finally {
    if (old === undefined) delete process.env.YOURTASK_SUPERADMIN_SPACE_IDS;
    else process.env.YOURTASK_SUPERADMIN_SPACE_IDS = old;
    if (pm === undefined) delete process.env.YOURTASK_PM_SPACE_IDS;
    else process.env.YOURTASK_PM_SPACE_IDS = pm;
  }
});
