import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function mutate(method: string, path: string, body?: unknown, actor = admin) {
  return actor.request(method, path, body, await csrf(actor));
}
async function board(name: string, spaceId: string | null = "space-production") {
  const res = await mutate("POST", "/api/v1/boards", { name, spaceId, query: 'space = "production"' });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
test("shared filters are persistent, explicitly attached, versioned and leave base board filters unchanged", async () => {
  const first = await board("First"),
    second = await board("Second");
  const created = await mutate("POST", `/api/v1/boards/${first}/shared-filters`, {
    name: "High priority",
    query: 'priority = "high"',
  });
  expect(created.statusCode, created.body).toBe(201);
  const filter = created.json();
  expect((await mutate("DELETE", `/api/v1/boards/${first}`)).statusCode).toBe(409);
  const list = async (id: string) => (await admin.request("GET", `/api/v1/boards/${id}/shared-filters`)).json().items;
  expect(await list(first)).toHaveLength(1);
  expect(await list(second)).toEqual([]);
  expect((await mutate("POST", `/api/v1/boards/${second}/shared-filters/${filter.id}`)).statusCode).toBe(200);
  expect((await mutate("POST", `/api/v1/boards/${second}/shared-filters/${filter.id}`)).statusCode).toBe(200);
  expect(await list(second)).toHaveLength(1);
  expect((await mutate("DELETE", `/api/v1/board-filter-catalog/${filter.id}`)).statusCode).toBe(409);
  const updated = await mutate("PUT", `/api/v1/board-filter-catalog/${filter.id}`, {
    name: "Low priority",
    query: 'priority = "low"',
    version: filter.version,
  });
  expect(updated.statusCode, updated.body).toBe(200);
  expect((await list(first))[0].query).toBe('priority = "low"');
  expect((await list(second))[0].version).toBe(2);
  expect(
    (await mutate("PUT", `/api/v1/board-filter-catalog/${filter.id}`, { name: "Stale", query: "", version: 1 }))
      .statusCode,
  ).toBe(409);
  expect((await admin.request("GET", `/api/v1/boards/${first}`)).json().board.query).toBe('space = "production"');
  expect((await mutate("DELETE", `/api/v1/boards/${second}/shared-filters/${filter.id}`)).statusCode).toBe(204);
  expect(await list(second)).toEqual([]);
  expect(await list(first)).toHaveLength(1);
  expect((await mutate("DELETE", `/api/v1/board-filter-catalog/${filter.id}`)).statusCode).toBe(204);
  expect(await list(first)).toEqual([]);
});
test("readers can use board filters but cannot publish, attach or change them; private origins remain hidden", async () => {
  const shared = await board("Shared"),
    privateBoard = await board("Private", null);
  const anna = (await signIn(app, { login: "anna" })).user;
  const created = await mutate("POST", `/api/v1/boards/${privateBoard}/shared-filters`, {
    name: "Private filter",
    query: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id;
  expect(
    (await anna.request("GET", "/api/v1/board-filter-catalog")).json().items.some((f: { id: string }) => f.id === id),
  ).toBe(false);
  expect((await mutate("POST", `/api/v1/boards/${shared}/shared-filters/${id}`, undefined, anna)).statusCode).toBe(403);
  expect(
    (await mutate("POST", `/api/v1/boards/${shared}/shared-filters`, { name: "Denied", query: "" }, anna)).statusCode,
  ).toBe(403);
  expect(
    (await mutate("PUT", `/api/v1/board-filter-catalog/${id}`, { name: "Denied", query: "", version: 1 }, anna))
      .statusCode,
  ).toBe(404);
  expect((await app.inject({ method: "GET", url: "/api/v1/board-filter-catalog" })).statusCode).toBe(401);
  // Explicit publication onto a visible board shares the query, never ownership or ticket grants.
  expect((await mutate("POST", `/api/v1/boards/${shared}/shared-filters/${id}`)).statusCode).toBe(200);
  expect(
    (await anna.request("GET", `/api/v1/boards/${shared}/shared-filters`))
      .json()
      .items.map((f: { id: string }) => f.id),
  ).toContain(id);
  expect(
    (await mutate("PUT", `/api/v1/board-filter-catalog/${id}`, { name: "Denied", query: "", version: 1 }, anna))
      .statusCode,
  ).toBe(404);
});
test("saved hierarchy presets validate type sets and depths, are readable by colleagues and require board editing", async () => {
  const id = await board("Hierarchy");
  const path = `/api/v1/boards/${id}/hierarchy-views`;
  const created = await mutate("POST", path, { name: "Tasks", typeIds: ["type-task"], childDepth: -1 });
  expect(created.statusCode, created.body).toBe(201);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await anna.request("GET", path)).json().items[0]).toMatchObject({
    name: "Tasks",
    typeIds: ["type-task"],
    childDepth: -1,
  });
  expect((await mutate("POST", path, { name: "Denied", typeIds: ["type-task"], childDepth: 0 }, anna)).statusCode).toBe(
    403,
  );
  for (const body of [
    { name: "Bad type", typeIds: ["missing"], childDepth: 0 },
    { name: "Depth", typeIds: ["type-task"], childDepth: 51 },
    { name: "Empty", typeIds: [], childDepth: 0 },
  ])
    expect((await mutate("POST", path, body)).statusCode).toBe(400);
  expect((await mutate("DELETE", `${path}/${created.json().id}`)).statusCode).toBe(204);
  expect((await admin.request("GET", path)).json().items).toEqual([]);
});

test("server selection tokens recheck current ACL, reject extra members and expire without revealing private origins", async () => {
  const id = await board("Selection");
  const created = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Selection member",
  });
  expect(created.statusCode, created.body).toBe(201);
  const card = created.json();
  const snapshot = await mutate("POST", `/api/v1/boards/${id}/selection`, { keys: [card.key] });
  expect(snapshot.statusCode, snapshot.body).toBe(201);
  const q = snapshot.json().query;
  expect(q.length).toBeLessThan(100);
  const anna = (await signIn(app, { login: "anna" })).user;
  const tree = async (actor = admin) =>
    await actor.request("GET", `/api/v1/tree?spaceId=space-production&q=${encodeURIComponent(q)}`);
  const initial = await tree();
  expect(initial.statusCode, initial.body).toBe(200);
  expect(initial.json().nodes[card.id]).toBeDefined();
  const hidden = await mutate("PUT", `/api/v1/tickets/${card.key}/visibility`, {
    version: card.version,
    visibility: "hidden",
    allow: [],
  });
  expect(hidden.statusCode, hidden.body).toBe(200);
  expect((await tree(anna)).json().nodes[card.id]).toBeUndefined();
  expect((await mutate("POST", `/api/v1/boards/${id}/selection`, { keys: ["AOS-999999"] })).statusCode).toBe(409);
  await app.db.prepare("UPDATE board_selection_snapshots SET expires_at=1").run();
  expect((await tree()).statusCode).toBe(400);
  const personal = await board("Private selection", null);
  const privateSnapshot = await mutate("POST", `/api/v1/boards/${personal}/selection`, { keys: [card.key] });
  expect(privateSnapshot.statusCode, privateSnapshot.body).toBe(201);
  expect(
    (
      await anna.request(
        "GET",
        `/api/v1/tree?spaceId=space-production&q=${encodeURIComponent(privateSnapshot.json().query)}`,
      )
    ).statusCode,
  ).toBe(400);
});

test("5001 synthetic tickets retain equal board, table and tree membership using a short server token", async () => {
  const id = await board("Scale board");
  const created = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Scale template",
  });
  expect(created.statusCode, created.body).toBe(201);
  const template = created.json();
  const keys: string[] = [];
  await app.db.transaction(async () => {
    const insert = app.db.prepare(
      "INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,created_at,updated_at,status_changed_at) SELECT ?,?,?,space_id,type_id,status_id,?,created_at,updated_at,status_changed_at FROM tickets WHERE id=?",
    );
    for (let i = 1; i <= 5001; i++) {
      const key = `AOS-${template.number + i + 10000}`;
      keys.push(key);
      await insert.run(`scale-${i}`, template.number + i + 10000, key, "Scale member", template.id);
    }
  })();
  const projected = await admin.request("GET", `/api/v1/boards/${id}`);
  expect(projected.statusCode, projected.body).toBe(200);
  expect(projected.json().cards).toHaveLength(5002);
  expect(projected.json().overflow).toBe(0);
  const snapshot = await mutate("POST", `/api/v1/boards/${id}/selection`, { keys });
  expect(snapshot.statusCode, snapshot.body).toBe(201);
  const q = snapshot.json().query;
  expect(q.length).toBeLessThan(100);
  const search = await admin.request("GET", `/api/v1/search?q=${encodeURIComponent(q)}`);
  expect(search.statusCode, search.body).toBe(200);
  expect(search.json().total).toBe(5001);
  const tree = await admin.request("GET", `/api/v1/tree?spaceId=space-production&q=${encodeURIComponent(q)}`);
  expect(tree.statusCode, tree.body).toBe(200);
  expect(Object.keys(tree.json().nodes)).toHaveLength(5001);
  expect(
    Object.values(tree.json().nodes as Record<string, { key: string }>)
      .map((node) => node.key)
      .sort(),
  ).toEqual([...keys].sort());
}, 60000);

test("cross-space board snapshots keep their exact selection on table and tree without changing space ACL", async () => {
  const id = await board("Cross space");
  expect((await mutate("PATCH", `/api/v1/boards/${id}`, { query: "" })).statusCode).toBe(200);
  const cards = [];
  for (const spaceId of ["space-production", "space-infrastructure"]) {
    const res = await mutate("POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title: "Cross-space member" });
    expect(res.statusCode, res.body).toBe(201);
    cards.push(res.json());
  }
  const snapshot = await mutate("POST", `/api/v1/boards/${id}/selection`, { keys: cards.map((card) => card.key) });
  expect(snapshot.statusCode, snapshot.body).toBe(201);
  const q = encodeURIComponent(snapshot.json().query);
  const table = await admin.request("GET", `/api/v1/search?q=${q}`);
  expect(table.statusCode, table.body).toBe(200);
  expect(table.json().total).toBe(2);
  const tree = await admin.request("GET", `/api/v1/tree?spaceId=space-production&q=${q}`);
  expect(tree.statusCode, tree.body).toBe(200);
  expect(Object.keys(tree.json().nodes).sort()).toEqual(cards.map((card) => card.id).sort());
});

test("Task and Request can be created directly under Goal without changing their identities or allowing cycles", async () => {
  const goal = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-goal",
    title: "Synthetic goal",
  });
  expect(goal.statusCode, goal.body).toBe(201);
  for (const typeId of ["type-task", "type-request"]) {
    const child = await mutate("POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId,
      title: "Direct child",
      parentKey: goal.json().key,
    });
    expect(child.statusCode, child.body).toBe(201);
    expect(child.json().relations.parents.map((parent: { key: string }) => parent.key)).toContain(goal.json().key);
    const cycle = await mutate("POST", `/api/v1/tickets/${goal.json().key}/parents`, { parentKey: child.json().key });
    expect(cycle.statusCode, cycle.body).toBe(422);
  }
});

test("shared searches remain scoped, live, explicitly pinned and private again after unsharing", async () => {
  const first = await board("General"),
    other = await board("Second");
  const source = {
    name: "FT#1",
    query: "priority = high or type = Story order by key desc",
    shared: true,
    spaceId: "space-production",
  };
  const saved = await mutate("POST", "/api/v1/filters", source);
  expect(saved.statusCode, saved.body).toBe(201);
  const own = await mutate("POST", "/api/v1/filters", { ...source, shared: false, name: "Mine" });
  expect(own.statusCode, own.body).toBe(201);
  const anna = (await signIn(app, { login: "anna" })).user;
  const catalog = async (who = admin) => (await who.request("GET", "/api/v1/board-filter-catalog")).json().items;
  const attached = async (id: string, who = admin) =>
    (await who.request("GET", "/api/v1/boards/" + id + "/shared-filters")).json().items;
  const filter = (await catalog()).find((f: { name: string }) => f.name === source.name);
  expect(filter).toBeTruthy();
  expect(filter).toMatchObject({ spaceId: "space-production", name: "FT#1" });
  expect(filter.query).toMatch(/^space = "space-production" and \(.* or .*\)$/);
  expect(filter.owner).toBeUndefined();
  expect(await catalog(anna)).toContainEqual(filter);
  expect(await catalog()).not.toContainEqual(expect.objectContaining({ name: "Mine" }));
  const root = "/api/v1/boards/" + first + "/shared-filters/";
  const url = root + encodeURIComponent(filter.id);
  expect((await mutate("POST", root + "search%3A" + own.json().id)).statusCode).toBe(404);
  expect((await mutate("POST", url, undefined, anna)).statusCode).toBe(403);
  expect(await attached(first)).toEqual([]);
  expect((await mutate("POST", url)).statusCode).toBe(200);
  expect((await mutate("POST", url)).statusCode).toBe(200);
  expect(await attached(first, anna)).toEqual([filter]);
  expect(await attached(other)).toEqual([]);
  const path = "/api/v1/filters/" + saved.json().id;
  expect((await mutate("PUT", path, { ...source, name: "Edited", query: "priority = urgent" })).statusCode).toBe(200);
  expect((await attached(first, anna))[0].name).toBe("Edited");
  expect((await mutate("DELETE", url)).statusCode).toBe(204);
  expect(await attached(first)).toEqual([]);
  expect((await mutate("POST", url)).statusCode).toBe(200);
  expect((await mutate("PUT", path, { ...source, shared: false })).statusCode).toBe(200);
  expect(await attached(first, anna)).toEqual([]);
  expect(await attached(first)).toEqual([]);
  expect((await mutate("PUT", path, source)).statusCode).toBe(200);
  expect(await attached(first)).toEqual([]);
  expect((await mutate("POST", url)).statusCode).toBe(200);
  expect((await mutate("DELETE", path)).statusCode).toBe(204);
  expect(await attached(first)).toEqual([]);
});
