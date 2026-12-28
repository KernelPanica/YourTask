import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  wipCount,
  type Board,
  type BoardView,
  type HistoryEntry,
  type SharedWorkView,
  type StatusScheme,
  type Ticket,
} from "@yourtask/contracts";
import { computeProgress } from "../../../packages/contracts/src/hierarchy.js";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { grantManagement } from "./role-fixtures.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function request<T>(method: string, path: string, body?: unknown, actor = admin): Promise<T> {
  const result = await actor.request(method, path, body, await csrf(actor));
  expect(result.statusCode, result.body).toBeLessThan(300);
  return result.json() as T;
}
const fresh = (key: string) => request<Ticket>("GET", `/api/v1/tickets/${key}`);
const create = async (title: string, extra: Record<string, unknown> = {}) => {
  const { values, ...rest } = extra;
  const item = await request<Ticket>("POST", "/api/v1/tickets", {
    title,
    spaceId: "space-production",
    typeId: "type-task",
    ...rest,
  });
  return values ? request<Ticket>("PATCH", `/api/v1/tickets/${item.key}`, { version: item.version, values }) : item;
};
test("ST07 a PM creates a personal filtered view alongside the common board without a space or ticket clone", async () => {
  const pm = (await signIn(app, { login: "ben" })).user;
  const me = await request<{ user: { id: string } }>("GET", "/api/v1/me", undefined, pm);
  await grantManagement(admin, me.user.id, "profile-team-pm");
  const team = await request<{ id: string }>("POST", "/api/v1/feature-teams", {
    name: "Synthetic managed FT",
    pmId: me.user.id,
  });
  const item = await create("Single shared source");
  await request("PUT", `/api/v1/tickets/${item.key}/shared`, {
    version: item.version,
    teamIds: [team.id],
    coordinatorId: null,
  });
  const scheme = await request<StatusScheme>("GET", "/api/v1/ticket-types/type-task/scheme?spaceId=space-production");
  const working = scheme.statuses.find((status) => status.category === "in_progress" && !status.waiting)!;
  await request("POST", `/api/v1/tickets/${item.key}/transition`, {
    version: (await fresh(item.key)).version,
    statusId: working.id,
  });
  const spacesBefore = await app.db.prepare("SELECT count(*) AS n FROM spaces").get();
  const ticketsBefore = await app.db.prepare("SELECT count(*) AS n FROM tickets").get();
  const general = await request<Board>("POST", "/api/v1/boards", {
    name: "Synthetic common board",
    spaceId: "space-production",
    query: "",
  });
  const personal = await request<Board>(
    "POST",
    "/api/v1/boards",
    { name: "Synthetic PM view", spaceId: null, query: `involvedTeams = "${team.id}"` },
    pm,
  );
  const commonView = await request<BoardView>("GET", `/api/v1/boards/${general.id}`);
  const pmView = await request<BoardView>("GET", `/api/v1/boards/${personal.id}`, undefined, pm);
  expect(commonView.cards.find((card) => card.id === item.id)?.key).toBe(item.key);
  expect(pmView.cards.filter((card) => card.id === item.id)).toHaveLength(1);
  expect(wipCount([...commonView.cards, ...pmView.cards], [working.name])).toBe(1);
  expect(await app.db.prepare("SELECT count(*) AS n FROM spaces").get()).toEqual(spacesBefore);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual(ticketsBefore);
});
test("ST07 distinguishes ownerless inference, an owner, and explicit common work without duplicate tickets", async () => {
  const teams = [];
  for (const name of ["Synthetic FT1", "Synthetic FT2"])
    teams.push(await request<{ id: string }>("POST", "/api/v1/feature-teams", { name }));
  const ids = teams.map((t) => t.id);
  const parent = await create("Unowned parent");
  const child = await create("FT1 child", { parentKey: parent.key, values: { team: ids[0] } });
  const inferred = await request<SharedWorkView>("GET", `/api/v1/tickets/${parent.key}/shared`);
  expect(inferred.ticket.values.team).toBeUndefined();
  expect(inferred.explicitlyShared).toBe(false);
  expect(inferred.manualTeamIds).toEqual([]);
  expect(inferred.computedTeams?.map((t) => t.id)).toEqual([ids[0]]);
  const board = await request<Board>("POST", "/api/v1/boards", {
    name: "Synthetic general",
    spaceId: "space-production",
    query: "",
  });
  let view = await request<BoardView>("GET", `/api/v1/boards/${board.id}`);
  expect(view.cards.find((card) => card.id === parent.id)?.sharedWork).toBeUndefined();
  const common = await request<SharedWorkView>("PUT", `/api/v1/tickets/${parent.key}/shared`, {
    version: (await fresh(parent.key)).version,
    coordinatorId: null,
    teamIds: ids,
  });
  expect(common.explicitlyShared).toBe(true);
  expect(new Set(common.involvedTeams.map((t) => t.id))).toEqual(new Set(ids));
  view = await request<BoardView>("GET", `/api/v1/boards/${board.id}`);
  expect(view.cards.filter((card) => card.id === parent.id)).toHaveLength(1);
  expect(view.cards.find((card) => card.id === parent.id)?.sharedWork?.total).toBe(1);
  const owned = await create("Owned parent", { values: { team: ids[0] } });
  const otherChild = await create("FT2 child", { parentKey: owned.key, values: { team: ids[1] } });
  const ownedView = await request<SharedWorkView>("GET", `/api/v1/tickets/${owned.key}/shared`);
  expect(ownedView.ticket.values.team).toBe(ids[0]);
  expect(ownedView.explicitlyShared).toBe(false);
  expect(ownedView.computedTeams?.map((t) => t.id)).toEqual([ids[1]]);
  expect(ownedView.canConfigure).toBe(false);
  const beforeChild = await fresh(otherChild.key);
  const moved = await request<Ticket>("PATCH", `/api/v1/tickets/${owned.key}`, {
    version: (await fresh(owned.key)).version,
    values: { team: ids[1] },
  });
  expect(moved.id).toBe(owned.id);
  expect(moved.key).toBe(owned.key);
  expect(moved.values.team).toBe(ids[1]);
  const history = await request<{ items: HistoryEntry[] }>("GET", `/api/v1/tickets/${owned.key}/history`);
  expect(
    history.items.some(
      (entry) =>
        entry.field === "values.team" &&
        entry.source === "person" &&
        entry.from?.raw === ids[0] &&
        entry.to?.raw === ids[1],
    ),
  ).toBe(true);
  const reader = (await signIn(app, { login: "anna" })).user;
  const denied = await reader.request(
    "PATCH",
    `/api/v1/tickets/${owned.key}`,
    { version: moved.version, values: { team: ids[0] } },
    await csrf(reader),
  );
  expect(denied.statusCode).toBe(403);
  expect((await fresh(owned.key)).values.team).toBe(ids[1]);
  expect(await fresh(otherChild.key)).toEqual(beforeChild);
  expect((await fresh(child.key)).values.team).toBe(ids[0]);
  for (const teamId of ids) {
    const filtered = await request<Board>("POST", "/api/v1/boards", {
      name: `Synthetic team ${teamId}`,
      spaceId: "space-production",
      query: `team = "${teamId}" or involvedTeams = "${teamId}"`,
    });
    const result = await request<BoardView>("GET", `/api/v1/boards/${filtered.id}`);
    expect(result.cards.filter((card) => card.id === parent.id)).toHaveLength(1);
  }
});
test("ST08 a 21-child parent restores stable keys and multiple-parent links after trash", async () => {
  const parent = await create("21 children"),
    second = await create("Second parent");
  const children = [];
  for (let i = 0; i < 21; i++) children.push(await create(`Child ${i + 1}`, { parentKey: parent.key }));
  await request("POST", `/api/v1/tickets/${children[0]!.key}/parents`, { parentKey: second.key });
  const before = (await fresh(parent.key)).relations.children;
  expect(before).toHaveLength(21);
  expect(new Set(before.flatMap((item) => (item.available ? [item.key] : []))).size).toBe(21);
  const deleted = await request<{ batchId: string }>("POST", "/api/v1/tickets/trash", {
    keys: [parent.key],
    children: "keep",
  });
  await request("POST", "/api/v1/trash/restore", { batchId: deleted.batchId });
  expect((await fresh(parent.key)).key).toBe(parent.key);
  expect((await fresh(parent.key)).relations.children.map((item) => (item.available ? item.key : null))).toEqual(
    before.map((item) => (item.available ? item.key : null)),
  );
  expect((await fresh(children[0]!.key)).relations.parents.filter((item) => item.available)).toHaveLength(2);
});
test("ST08 repeated child references count once while independent checklist items stay independent", () => {
  const child = { id: "one", category: "done" as const, outcome: "done", weight: 2 };
  expect(
    computeProgress(
      "both",
      false,
      "queue",
      [{ done: false, childId: "one" }, { done: false, childId: "one" }, { done: false }, { done: true }],
      [child, child],
    ),
  ).toEqual({ done: 2, total: 3, percent: 67 });
  expect(computeProgress("children", false, "queue", [], [child, child])).toEqual({ done: 1, total: 1, percent: 100 });
});
