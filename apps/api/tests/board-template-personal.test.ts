import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

async function send(user: Client, method: string, url: string, body?: unknown, status = 200) {
  const response = await user.request(method, url, body, await csrf(user));
  expect(response.statusCode, response.body).toBe(status);
  return response.json();
}

async function fixture() {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const anna = (await signIn(app, { login: "anna" })).user;
  for (const profile of (await app.db.prepare("SELECT id,rights FROM access_profiles").all()) as {
    id: string;
    rights: string;
  }[]) {
    const rights = JSON.parse(profile.rights);
    delete rights.boards_space;
    await app.db.prepare("UPDATE access_profiles SET rights=? WHERE id=?").run(JSON.stringify(rights), profile.id);
  }
  const source = await send(
    admin,
    "POST",
    "/api/v1/boards",
    {
      name: "Template source",
      query: "type = story",
      spaceId: "space-production",
      lanes: "involvedTeams",
    },
    201,
  );
  const template = await send(admin, "POST", `/api/v1/boards/${source.id}/templates`, { name: "Reusable" }, 201);
  return { admin, anna, source: source as Board, template, url: `/api/v1/board-templates/${template.id}/instantiate` };
}

test("copying a space rebinds its boards to the newly allocated workflow IDs", async () => {
  const { admin, source } = await fixture();
  const saved = await send(
    admin,
    "POST",
    "/api/v1/spaces/space-production/templates",
    { name: "Independent space" },
    201,
  );
  const cloned = await send(
    admin,
    "POST",
    `/api/v1/space-templates/${saved.id}/instantiate`,
    { name: "Independent copy", requestId: "board-copy" },
    201,
  );
  const row = (await app.db
    .prepare("SELECT zones FROM boards WHERE space_id=? AND name=?")
    .get(cloned.id, source.name)) as { zones: string };
  const zones = JSON.parse(row.zones) as Board["zones"];
  const statusIds = (zones: Board["zones"]) =>
    zones.flatMap((zone) => zone.bindings?.flatMap((binding) => binding.ids) ?? []);
  const previous = new Set(statusIds(source.zones));
  const current = statusIds(zones);
  expect(current.length).toBeGreaterThan(0);
  expect(current).toHaveLength(previous.size);
  expect(current.some((id) => previous.has(id))).toBe(false);
  const statuses = (await app.db
    .prepare("SELECT s.id FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id WHERE sc.space_id=?")
    .all(cloned.id)) as { id: string }[];
  expect(statuses.map(({ id }) => id)).toEqual(expect.arrayContaining(current));
  expect(zones.map((z) => z.statuses)).toEqual(source.zones.map((z) => z.statuses));
});

test("readers without board configuration rights create private template instances and replay safely", async () => {
  const { admin, anna, source, template, url } = await fixture();
  const spaces = await send(anna, "GET", "/api/v1/spaces");
  expect(spaces.items.every((space: { rights: string[] }) => !space.rights.includes("boards_space"))).toBe(true);
  const templates = await send(anna, "GET", "/api/v1/board-templates");
  expect(templates.items.some((item: { id: string }) => item.id === template.id)).toBe(true);
  const options = { name: "My snapshot", requestId: "personal", version: template.version };
  const board = await send(anna, "POST", url, options, 201);
  const me = await send(anna, "GET", "/api/v1/me");
  expect(board.owner).toEqual({ kind: "person", userId: me.user.id });
  expect(board).toMatchObject({ query: source.query, lanes: source.lanes, zones: source.zones, canEdit: true });
  expect((await send(anna, "POST", url, { ...options, spaceId: null }, 201)).id).toBe(board.id);
  await send(anna, "POST", url, { ...options, name: "Changed request" }, 409);
  await send(admin, "GET", `/api/v1/boards/${board.id}`, undefined, 404);
  await send(
    anna,
    "POST",
    url,
    { name: "Unauthorized space board", requestId: "space", spaceId: "space-production" },
    403,
  );
  const shared = await send(
    admin,
    "POST",
    url,
    { name: "Shared snapshot", requestId: "admin-space", spaceId: "space-production" },
    201,
  );
  expect(shared.owner).toMatchObject({ kind: "space", spaceId: "space-production" });
});

test("personal template creation enforces source visibility, template version and owner input", async () => {
  const { admin, anna, template, url } = await fixture();
  await send(anna, "POST", url, { name: "Stale", requestId: "stale", version: template.version + 1 }, 409);
  const forged = await send(
    anna,
    "POST",
    url,
    { name: "Forged owner", requestId: "forged", ownerId: "another-user" },
    201,
  );
  const me = await send(anna, "GET", "/api/v1/me");
  expect(forged.owner).toEqual({ kind: "person", userId: me.user.id });
  const hidden = await send(
    admin,
    "POST",
    "/api/v1/boards",
    { name: "Hidden source", query: "", spaceId: "space-direction" },
    201,
  );
  const hiddenTemplate = await send(admin, "POST", `/api/v1/boards/${hidden.id}/templates`, { name: "Hidden" }, 201);
  const visible = await send(anna, "GET", "/api/v1/board-templates");
  expect(visible.items.some((item: { id: string }) => item.id === hiddenTemplate.id)).toBe(false);
  await send(
    anna,
    "POST",
    `/api/v1/board-templates/${hiddenTemplate.id}/instantiate`,
    { name: "Hidden copy", requestId: "hidden" },
    404,
  );
});
