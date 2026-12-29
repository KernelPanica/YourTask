import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { makeReader } from "./scenario-rights.js";

const signer = generateKeyPairSync("ed25519");
const publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function assertion(subject: string) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" })}.${encode({
    iss: "yourdash",
    aud: "urn:yourtask:yourdash:work",
    scope: "work:read",
    sub: subject,
    iat: now,
    exp: now + 45,
  })}`;
  return `Bearer ${body}.${sign(null, Buffer.from(body), signer.privateKey).toString("base64url")}`;
}
interface Projection {
  total: number;
  items: {
    id: string;
    key: string;
    title: string;
    titleOnly: boolean;
    timeline?: {
      dimensions: {
        space: { id: string; name: string }[];
        goal: { id: string; name: string }[];
        parent: { id: string; name: string }[];
      };
    };
  }[];
}
let app: FastifyInstance, admin: Client, editor: Client, reader: Client;
let first: Ticket, second: Ticket, shared: Ticket;
let initialSpaces: unknown, initialTickets: number;
async function send<T>(actor: Client, method: string, url: string, body?: unknown): Promise<T> {
  const response = await actor.request(method, url, body, await csrf(actor));
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? (undefined as T) : (response.json() as T);
}
const fresh = (key: string) => send<Ticket>(editor, "GET", `/api/v1/tickets/${key}`);
async function projected(subject: string, q: string): Promise<Projection> {
  const response = await app.inject({
    url: "/api/v1/integrations/yourdash/tickets?" + new URLSearchParams({ q, limit: "100" }),
    headers: { authorization: assertion(subject) },
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  return response.json() as Projection;
}
const goals = (projection: Projection, key = shared.key) =>
  projection.items.find((item) => item.key === key)!.timeline!.dimensions.goal;
const create = (title: string, typeId: string, parentKey?: string) =>
  send<Ticket>(editor, "POST", "/api/v1/tickets", {
    title,
    typeId,
    spaceId: "space-production",
    ...(parentKey ? { parentKey } : {}),
  });
beforeEach(async () => {
  app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  admin = (await signIn(app, { login: "admin" })).user;
  editor = (await signIn(app, { login: "anna" })).user;
  reader = (await signIn(app, { login: "vera" })).user;
  // Disposable fixture participants use existing stock roles; no role definition or product setting changes.
  await app.db
    .prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-anna','ys-dev-vera')")
    .run();
  const editorId = (await send<{ user: { id: string } }>(editor, "GET", "/api/v1/me")).user.id;
  await send(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id: editorId },
    place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
    profileId: "profile-guild-lead",
  });
  await makeReader(app, reader);
  const spaces = await send<{ items: { id: string; rights: string[] }[] }>(editor, "GET", "/api/v1/spaces");
  expect(spaces.items.find((space) => space.id === "space-production")!.rights).toEqual(
    expect.arrayContaining(["create", "move", "edit"]),
  );
  initialSpaces = await app.db.prepare("SELECT count(*) AS n FROM spaces").get();
  initialTickets = ((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n;
  first = await create("Зелёный маяк / 2041", "type-goal");
  second = await create("Стеклянный сад · Ω", "type-goal");
  shared = await create("Одна работа для двух произвольных целей", "type-task", first.key);
  await send(editor, "POST", `/api/v1/tickets/${shared.key}/parents`, { parentKey: second.key });
});
afterEach(async () => app?.close());

test("7.1/7.2 an authorized participant configures arbitrary Goal parents; shared work and repeated live projection preserve canonical identities", async () => {
  const query = `key in ("${first.key}","${second.key}","${shared.key}")`;
  const initial = await projected("ys-test-anna", query);
  expect(initial.total).toBe(3);
  expect(initial.items).toHaveLength(3);
  const space = (await app.db.prepare("SELECT id,name FROM spaces WHERE id=?").get(shared.spaceId)) as {
    id: string;
    name: string;
  };
  for (const item of initial.items) expect(item.timeline!.dimensions.space).toEqual([space]);
  await app.db.prepare("UPDATE spaces SET name=? WHERE id=?").run("Synthetic renamed space", space.id);
  expect((await projected("ys-test-anna", query)).items[0]!.timeline!.dimensions.space).toEqual([
    { id: space.id, name: "Synthetic renamed space" },
  ]);
  expect(new Set(initial.items.map((item) => item.key)).size).toBe(3);
  expect(initial.items.map((item) => item.key).sort()).toEqual([first.key, second.key, shared.key].sort());
  expect(initial.items.find((item) => item.key === shared.key)!.id).toBe(shared.id);
  expect(goals(initial).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
    [first, second]
      .map((goal) => ({ id: goal.key, name: goal.key + " · " + goal.title }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  // The Gantt selection need not include its Goal ancestors to project their permitted labels.
  const childOnly = await projected("ys-test-anna", `key = "${shared.key}"`);
  expect(childOnly.total).toBe(1);
  expect(goals(childOnly)).toEqual(goals(await projected("ys-test-anna", `key = "${shared.key}"`)));
  expect(new Set(goals(childOnly).map((goal) => goal.id)).size).toBe(2);
  const renamed = "Полярная библиотека / пользовательское направление";
  await send(editor, "PATCH", `/api/v1/tickets/${second.key}`, {
    version: (await fresh(second.key)).version,
    title: renamed,
  });
  await send(editor, "DELETE", `/api/v1/tickets/${shared.key}/parents/${first.key}`);
  const changed = await projected("ys-test-anna", `key = "${shared.key}"`);
  expect(changed.items).toHaveLength(1);
  expect(changed.items[0]!.key).toBe(shared.key);
  expect(changed.items[0]!.id).toBe(shared.id);
  expect(goals(changed)).toEqual([{ id: second.key, name: second.key + " · " + renamed }]);
  expect(changed.items[0]!.timeline!.dimensions.parent).toEqual(goals(changed));
  expect(goals(await projected("ys-test-anna", `key = "${shared.key}"`))).toEqual(goals(changed));
  expect((await fresh(shared.key)).title).toBe(shared.title);
  expect(((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n).toBe(
    initialTickets + 3,
  );
  expect(await app.db.prepare("SELECT count(*) AS n FROM spaces").get()).toEqual(initialSpaces);
});

test("a reader cannot create, rename or reparent Goals and cannot learn an inaccessible Goal from an explicitly open shared child", async () => {
  const before = await fresh(shared.key);
  for (const [method, url, body] of [
    ["POST", "/api/v1/tickets", { title: "Denied new Goal", typeId: "type-goal", spaceId: "space-production" }],
    ["PATCH", `/api/v1/tickets/${first.key}`, { version: (await fresh(first.key)).version, title: "Denied rename" }],
    ["POST", `/api/v1/tickets/${shared.key}/parents`, { parentKey: first.key }],
    ["DELETE", `/api/v1/tickets/${shared.key}/parents/${second.key}`, undefined],
  ] as const) {
    const response = await reader.request(method, url, body, await csrf(reader));
    expect(response.statusCode, response.body).toBe(403);
  }
  expect(await fresh(shared.key)).toEqual(before);
  expect((await fresh(first.key)).title).toBe(first.title);
  expect(((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n).toBe(
    initialTickets + 3,
  );
  const visible = await projected("ys-dev-vera", `key = "${shared.key}"`);
  expect(
    goals(visible)
      .map((goal) => goal.id)
      .sort(),
  ).toEqual([first.key, second.key].sort());
  await send(editor, "PUT", `/api/v1/tickets/${shared.key}/visibility`, {
    version: (await fresh(shared.key)).version,
    visibility: "open",
    allow: [],
  });
  await send(editor, "PUT", `/api/v1/tickets/${first.key}/visibility`, {
    version: (await fresh(first.key)).version,
    visibility: "hidden",
    allow: [],
  });
  const restricted = await projected("ys-dev-vera", "");
  expect(restricted.items.find((item) => item.key === shared.key)?.titleOnly).toBe(false);
  expect(goals(restricted)).toEqual([{ id: second.key, name: second.key + " · " + second.title }]);
  expect(restricted.items.find((item) => item.key === shared.key)!.timeline!.dimensions.parent).toEqual(
    goals(restricted),
  );
  expect(restricted.items.some((item) => item.key === first.key)).toBe(false);
  expect(JSON.stringify(restricted)).not.toContain(first.key);
  expect(JSON.stringify(restricted)).not.toContain(first.title);
  expect((await reader.request("GET", `/api/v1/tickets/${first.key}`)).statusCode).toBe(404);
  expect(
    goals(await projected("ys-test-anna", `key = "${shared.key}"`))
      .map((goal) => goal.id)
      .sort(),
  ).toEqual([first.key, second.key].sort());
  expect(await app.db.prepare("SELECT count(*) AS n FROM spaces").get()).toEqual(initialSpaces);
});
