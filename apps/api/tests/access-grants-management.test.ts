import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AccessGrantInput, AccessGrant, AccessProfile, Me, Space, Ticket, TicketType } from "@yourtask/contracts";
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

test("branch- and dimension-restricted rights cannot manage the whole space", async () => {
  const { space, annaId, input } = await fixtures();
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
    rights: { grant: ["all"], configure: ["all"], export: ["all"], wip_override: ["all"], edit: ["all"] },
  });
  expect(profile.statusCode, profile.body).toBe(201);
  const fieldGrant = input(null, profile.json().id);
  fieldGrant.place = { ...place(null), fieldKey: "team", fieldValue: team.json().id };
  expect((await write(admin, "POST", "/api/v1/access/grants", fieldGrant)).statusCode).toBe(201);
  const branchGrant = input(space.id, profile.json().id, annaId);
  branchGrant.place = { ...place(space.id), branchKey: branch.key };
  expect((await write(admin, "POST", "/api/v1/access/grants", branchGrant)).statusCode).toBe(201);

  for (const client of [ben, anna]) {
    const spaces = (await client.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>().items;
    const entry = spaces.find((item) => item.id === space.id);
    expect(entry).toBeDefined();
    for (const right of ["grant", "configure", "export", "wip_override"]) {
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
      expect(response.json<Ticket>().permissions).toMatchObject({ edit: true, export: true });
    }
    const response = await client.request("GET", `/api/v1/tickets/${outside.key}`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<Ticket>().permissions).toMatchObject({ edit: false, export: false });
  }
});
