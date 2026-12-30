import { makeReader } from "./scenario-rights.js";
import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { DevYourWiki, SignInAgainError } from "../src/integrations/yourwiki.js";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});
const url = "http://localhost:3000/dev/yourwiki/documents/gdd-combat";
const route = "/api/v1/wiki-link-targets";
async function create(admin: Client, title: string) {
  const response = await admin.request(
    "POST",
    "/api/v1/tickets",
    { spaceId: "space-production", typeId: "type-story", title },
    await csrf(admin),
  );
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as Ticket;
}
async function search(user: Client, href = url, q = "") {
  return user.request("GET", `${route}?${new URLSearchParams({ url: href, q })}`);
}
async function save(user: Client, keys: string[], href = url) {
  return user.request("POST", route, { url: href, keys }, await csrf(user));
}

test("picker validates delegated Wiki read and saves links atomically and idempotently with normal audit", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const first = await create(admin, "Picker first");
  const second = await create(admin, "Picker second");
  const initial = await search(admin, url, "Picker");
  expect(initial.statusCode, initial.body).toBe(200);
  expect(initial.json().document).toEqual({ id: "gdd-combat", title: "ГДД: боевая система", url });
  expect(initial.json().items).toEqual(
    expect.arrayContaining([
      { key: first.key, title: first.title, typeId: first.typeId, linked: false },
      { key: second.key, title: second.title, typeId: second.typeId, linked: false },
    ]),
  );
  expect((await search(admin, url, first.key)).json().items.map((item: { key: string }) => item.key)).toEqual([
    first.key,
  ]);
  expect((await save(admin, [first.key, "AOS-999999"])).statusCode).toBe(404);
  expect(await app.db.prepare("SELECT id FROM ticket_web_links WHERE ticket_id = ?").all(first.id)).toEqual([]);
  const prepareOriginal = app.db.prepare.bind(app.db);
  let inserts = 0;
  const prepare = vi.spyOn(app.db, "prepare").mockImplementation((sql) => {
    if (sql.includes("INSERT INTO ticket_web_links") && ++inserts === 2)
      throw new Error("Synthetic second link write failure");
    return prepareOriginal(sql);
  });
  expect((await save(admin, [first.key, second.key])).statusCode).toBe(500);
  prepare.mockRestore();
  expect(await app.db.prepare("SELECT id FROM ticket_web_links").all()).toEqual([]);
  expect(await app.db.prepare("SELECT ticket_id FROM ticket_history WHERE field = 'webLinks'").all()).toEqual([]);
  const saved = await save(admin, [first.key, second.key]);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toEqual({ keys: [first.key, second.key] });
  const before = await app.db.prepare("SELECT * FROM ticket_web_links ORDER BY ticket_id").all();
  expect(before).toHaveLength(2);
  expect((await save(admin, [first.key, second.key])).statusCode).toBe(200);
  expect(await app.db.prepare("SELECT * FROM ticket_web_links ORDER BY ticket_id").all()).toEqual(before);
  expect((await search(admin, url, "Picker")).json().items.every((item: { linked: boolean }) => item.linked)).toBe(
    true,
  );
  const ticket = (await admin.request("GET", `/api/v1/tickets/${first.key}`)).json() as Ticket;
  const history = await admin.request("GET", `/api/v1/tickets/${ticket.key}/history`);
  expect(history.statusCode, history.body).toBe(200);
  expect(history.body).toContain("webLinks");
  const noCsrf = await admin.request("POST", route, { url, keys: [first.key] });
  expect(noCsrf.statusCode).toBe(403);
  expect((await save(admin, [])).statusCode).toBe(400);
  expect((await save(admin, [first.key, first.key])).statusCode).toBe(400);
  for (const bad of [
    "https://example.test/documents/gdd-combat",
    `${url}?x=1`,
    `${url}#x`,
    url.replace("/documents/", "/other/"),
  ]) {
    expect((await search(admin, bad)).statusCode).toBe(400);
  }
});

test("picker excludes hidden, title-only, deleted and noneditable tickets and rechecks save rights", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const ben = (await signIn(app, { login: "ben" })).user;
  const tickets = [];
  for (const title of ["Picker open", "Picker hidden", "Picker title", "Picker deleted"])
    tickets.push(await create(admin, title));
  for (const [ticket, visibility] of [
    [tickets[1]!, "hidden"],
    [tickets[2]!, "title_only"],
  ] as const) {
    const response = await admin.request(
      "PUT",
      `/api/v1/tickets/${ticket.key}/visibility`,
      { version: ticket.version, visibility },
      await csrf(admin),
    );
    expect(response.statusCode, response.body).toBe(200);
  }
  await app.db.prepare("UPDATE tickets SET deleted_at = ? WHERE id = ?").run(Date.now(), tickets[3]!.id);
  const people = (await admin.request("GET", "/api/v1/people")).json().items;
  const person = people.find((item: { catalog?: { username: string } }) => item.catalog?.username === "ben");
  const teamResponse = await admin.request(
    "POST",
    "/api/v1/feature-teams",
    {
      name: "Picker team",
      key: "PickerTeam",
      pmId: person.id,
      memberIds: [person.id],
    },
    await csrf(admin),
  );
  expect(teamResponse.statusCode, teamResponse.body).toBe(201);
  const owned = await admin.request(
    "PATCH",
    `/api/v1/tickets/${tickets[0]!.key}`,
    {
      version: tickets[0]!.version,
      values: { team: teamResponse.json().id },
    },
    await csrf(admin),
  );
  expect(owned.statusCode, owned.body).toBe(200);
  const readonly = await create(admin, "Picker read only");
  const otherTeam = await admin.request(
    "POST",
    "/api/v1/feature-teams",
    { name: "Other picker team", key: "OtherPicker" },
    await csrf(admin),
  );
  expect(otherTeam.statusCode, otherTeam.body).toBe(201);
  const otherOwned = await admin.request(
    "PATCH",
    `/api/v1/tickets/${readonly.key}`,
    {
      version: readonly.version,
      values: { team: otherTeam.json().id },
    },
    await csrf(admin),
  );
  expect(otherOwned.statusCode, otherOwned.body).toBe(200);

  const result = await search(ben, url, "Picker");
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().items.map((item: { key: string }) => item.key)).toEqual([readonly.key, tickets[0]!.key]);
  const anna = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, anna);
  expect((await search(anna, url, "Picker")).json().items).toEqual([]);
  const denied = await save(anna, [tickets[0]!.key, readonly.key]);
  expect(denied.statusCode).toBe(403);
  expect(await app.db.prepare("SELECT id FROM ticket_web_links WHERE ticket_id = ?").all(tickets[0]!.id)).toEqual([]);
  const forbiddenDoc = url.replace("gdd-combat", "tech-camera");
  expect((await search(ben, forbiddenDoc)).statusCode).toBe(404);
  expect((await save(ben, [tickets[0]!.key], forbiddenDoc)).statusCode).toBe(404);
  expect((await search(admin, url.replace("gdd-combat", "missing"))).statusCode).toBe(404);
  expect((await save(admin, [tickets[0]!.key, tickets[1]!.key, tickets[2]!.key])).statusCode).toBe(200);
  const linkedPath = route + "?" + new URLSearchParams({ url, view: "linked" });
  const readOnly = await anna.request("GET", linkedPath);
  expect(readOnly.statusCode, readOnly.body).toBe(200);
  expect(readOnly.json().items).toEqual([
    { key: tickets[0]!.key, title: tickets[0]!.title, space: expect.any(String) },
  ]);
  expect((await admin.request("GET", linkedPath)).json().items).toHaveLength(3);
  expect(
    (await anna.request("GET", route + "?" + new URLSearchParams({ url: forbiddenDoc, view: "linked" }))).statusCode,
  ).toBe(404);
});

test("disabled Wiki integration produces an explicit product error", async () => {
  app = await createTestApp({ yourwiki: { mode: "off" } });
  const admin = (await signIn(app, { login: "admin" })).user;
  const result = await search(admin);
  expect(result.statusCode, result.body).toBe(502);
  expect(result.json().code).toBe("integration_unavailable");
});

test("Wiki delegation and availability failures are product errors with no fallback title", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const document = vi.spyOn(DevYourWiki.prototype, "document");
  document.mockRejectedValueOnce(new SignInAgainError("Synthetic expired delegation"));
  const expired = await search(admin);
  expect(expired.statusCode).toBe(409);
  expect(expired.json().code).toBe("conflict");
  document.mockRejectedValueOnce(new Error("Synthetic unavailable provider"));
  expect((await search(admin)).statusCode).toBe(502);
  await app.db.prepare("UPDATE dev_yourwiki_documents SET state = ? WHERE id = ?").run("trashed", "gdd-combat");
  const trashed = await search(admin);
  expect(trashed.statusCode).toBe(404);
  expect(trashed.json().code).toBe("not_found");
});

test("picker suggestions are capped at twenty editable live tickets", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  for (let index = 0; index < 23; index += 1) await create(admin, `Picker cap ${index}`);
  const result = await search(admin, url, "Picker cap");
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().items).toHaveLength(20);
});

test("the Task attachment picker uses the viewer and rechecks edit permission before a Wiki lookup", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const story = await create(admin, "Wiki picker");
  const path = `/api/v1/tickets/${story.key}/wiki-documents?q=${encodeURIComponent("камера")}`;
  const found = await admin.request("GET", path);
  expect(found.statusCode, found.body).toBe(200);
  expect(found.json().items).toEqual([
    { id: "tech-camera", title: "ТехГДД: камера", url: url.replace("gdd-combat", "tech-camera") },
  ]);
  expect(found.headers["cache-control"]).toContain("no-store");
  const anna = (await signIn(app, { login: "anna" })).user;
  const reader = await anna.request("GET", path);
  if (reader.statusCode === 200) expect(reader.json().items).toEqual([]);
  else expect([403, 404]).toContain(reader.statusCode);
  expect(reader.body).not.toContain("tech-camera");
  expect(reader.body).not.toContain("ТехГДД");
});
