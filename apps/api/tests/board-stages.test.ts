import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { boardLayout, type BoardView, type StatusScheme } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());

async function mutate(method: string, url: string, body: unknown) {
  return admin.request(method, url, body, await csrf(admin));
}
async function read(id: string): Promise<BoardView> {
  const res = await admin.request("GET", `/api/v1/boards/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

test("starter level three has fifteen shared stages", async () => {
  const created = await mutate("POST", "/api/v1/boards", {
    name: "Starter stages",
    spaceId: "space-production",
    query: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const view = await read(created.json().id);
  expect(view.prefs.detail).toBe(3);
  const layout = boardLayout(view.board.zones, view.prefs);
  expect(layout.columns).toHaveLength(15);
  expect(layout.columns.some((column) => column.statuses.includes("Backlog"))).toBe(true);
});

test("shared stage resolves each type, survives split and merge, and preserves cards and zone settings", async () => {
  const created = await mutate("POST", "/api/v1/boards", {
    name: "Stage roundtrip",
    spaceId: "space-production",
    query: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id as string;
  const path = `/api/v1/boards/${id}`;
  const taskRes = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Stage task",
  });
  const requestRes = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-request",
    title: "Stage request",
  });
  expect(taskRes.statusCode, taskRes.body).toBe(201);
  expect(requestRes.statusCode, requestRes.body).toBe(201);
  const tickets = [taskRes.json(), requestRes.json()];
  expect(tickets[0].statusId).not.toBe(tickets[1].statusId);
  const initial = await read(id);
  const backlog = initial.board.zones.find((zone) => zone.id === "Backlog")!;
  expect(backlog.bindings?.find((binding) => binding.label === "Backlog")?.ids).toEqual(
    expect.arrayContaining(tickets.map((t) => t.statusId)),
  );
  for (const ticket of tickets) {
    const card = initial.cards.find((item) => item.key === ticket.key)!;
    expect(card.columnKey).toBe("Backlog");
    const other = tickets.find((item) => item.typeId !== ticket.typeId)!;
    const target = ticket.typeId === "type-task" ? "status-task-to-do" : "status-request-to-do";
    const wrongTarget = other.typeId === "type-task" ? "status-task-to-do" : "status-request-to-do";
    const wrong = await mutate("POST", `${path}/move`, {
      key: ticket.key,
      version: card.version,
      zoneId: "ToDo",
      statusId: wrongTarget,
    });
    expect(wrong.statusCode, wrong.body).toBe(422);
    const moved = await mutate("POST", `${path}/move`, {
      key: ticket.key,
      version: card.version,
      zoneId: "ToDo",
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().ticket.statusId).toBe(target);
    const back = await mutate("POST", `${path}/move`, {
      key: ticket.key,
      version: moved.json().ticket.version,
      zoneId: "Backlog",
    });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().ticket.statusId).toBe(ticket.statusId);
  }
  const binding = backlog.bindings!.find((item) => item.label === "Backlog")!;
  const split = binding.ids.map((statusId, index) => ({
    label: `Backlog ${index + 1}`,
    ids: [statusId],
    groupLabel: "Backlog",
  }));
  const zones = initial.board.zones.map((zone) =>
    zone.id === "Backlog"
      ? {
          ...zone,
          color: "#123456",
          wipLimit: 9,
          statuses: split.map((item) => item.label),
          bindings: split,
        }
      : zone,
  );
  const saved = await mutate("PUT", `${path}/zones`, { zones });
  expect(saved.statusCode, saved.body).toBe(200);
  const separated = await read(id);
  const splitZone = separated.board.zones.find((zone) => zone.id === "Backlog")!;
  expect(splitZone).toMatchObject({
    color: "#123456",
    wipLimit: 9,
    position: backlog.position,
    bindings: split,
  });
  for (const ticket of tickets) {
    expect(separated.cards.find((card) => card.id === ticket.id)?.columnKey).toBe(
      split.find((item) => item.ids.includes(ticket.statusId))!.label,
    );
  }
  const mergedZones = separated.board.zones.map((zone) =>
    zone.id === "Backlog"
      ? {
          ...zone,
          statuses: ["Backlog"],
          bindings: [{ label: "Backlog", ids: binding.ids }],
        }
      : zone,
  );
  const merged = await mutate("PUT", `${path}/zones`, { zones: mergedZones });
  expect(merged.statusCode, merged.body).toBe(200);
  const reloaded = await read(id);
  expect(reloaded.board.zones.find((zone) => zone.id === "Backlog")).toMatchObject({
    color: "#123456",
    wipLimit: 9,
    position: backlog.position,
    bindings: [{ label: "Backlog", ids: binding.ids }],
  });
  for (const ticket of tickets)
    expect(reloaded.cards.find((card) => card.id === ticket.id)).toMatchObject({
      key: ticket.key,
      statusId: ticket.statusId,
      columnKey: "Backlog",
    });
  // A second reload and round trip must not accumulate or lose status IDs.
  const splitAgain = await mutate("PUT", `${path}/zones`, { zones });
  expect(splitAgain.statusCode, splitAgain.body).toBe(200);
  const secondSplit = await read(id);
  const secondMerge = await mutate("PUT", `${path}/zones`, {
    zones: secondSplit.board.zones.map((zone) =>
      zone.id === "Backlog"
        ? {
            ...zone,
            statuses: ["Backlog"],
            bindings: [{ label: "Backlog", ids: binding.ids }],
          }
        : zone,
    ),
  });
  expect(secondMerge.statusCode, secondMerge.body).toBe(200);
  const finalView = await read(id);
  expect(finalView.board.zones.find((zone) => zone.id === "Backlog")).toMatchObject({
    color: "#123456",
    wipLimit: 9,
    position: backlog.position,
    bindings: [{ label: "Backlog", ids: binding.ids }],
  });
  for (const ticket of tickets)
    expect(finalView.cards.find((card) => card.id === ticket.id)).toMatchObject({
      key: ticket.key,
      statusId: ticket.statusId,
      columnKey: "Backlog",
    });
  const newCard = await mutate("POST", `${path}/tickets`, {
    typeId: "type-task",
    title: "Created in stage",
    zoneId: "Backlog",
    statusId: tickets[0].statusId,
  });
  expect(newCard.statusCode, newCard.body).toBe(201);
  expect(newCard.json().ticket.statusId).toBe(tickets[0].statusId);
});

test("resetting a space scheme preserves the card column and replaces custom status IDs", async () => {
  const created = await mutate("POST", "/api/v1/boards", {
    name: "Scheme reset",
    spaceId: "space-production",
    query: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const boardId = created.json().id as string;
  const ticket = await mutate("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Reset keeps column",
  });
  expect(ticket.statusCode, ticket.body).toBe(201);
  const initial = await read(boardId);
  const initialCard = initial.cards.find((card) => card.id === ticket.json().id)!;
  expect(initialCard.columnKey).toBe("Backlog");
  const path = "/api/v1/ticket-types/type-task/scheme";
  const baseResponse = await admin.request("GET", path);
  expect(baseResponse.statusCode, baseResponse.body).toBe(200);
  const base = baseResponse.json<StatusScheme>();
  const custom = await mutate("PUT", path, {
    spaceId: "space-production",
    strictOrder: base.strictOrder,
    statuses: base.statuses.map((status) =>
      status.id === initialCard.statusId ? { ...status, name: "Custom queue" } : status,
    ),
  });
  expect(custom.statusCode, custom.body).toBe(200);
  const overridden = await read(boardId);
  const customCard = overridden.cards.find((card) => card.id === initialCard.id)!;
  expect(customCard.statusId).not.toBe(initialCard.statusId);
  expect(customCard.columnKey).toBe(initialCard.columnKey);
  const reset = await mutate("DELETE", path + "?spaceId=space-production", undefined);
  expect(reset.statusCode, reset.body).toBe(200);
  const restored = await read(boardId);
  expect(restored.cards.find((card) => card.id === initialCard.id)).toMatchObject({
    statusId: initialCard.statusId,
    columnKey: initialCard.columnKey,
  });
  const boundIds = restored.board.zones.flatMap((zone) => zone.bindings?.flatMap((binding) => binding.ids) ?? []);
  expect(boundIds).toContain(initialCard.statusId);
  for (const status of custom.json<StatusScheme>().statuses) expect(boundIds).not.toContain(status.id);
});

test("a detached board template keeps split columns after the source workflow is reset", async () => {
  const schemePath = "/api/v1/ticket-types/type-task/scheme";
  const base = (await admin.request("GET", schemePath)).json<StatusScheme>();
  const custom = await mutate("PUT", schemePath, {
    spaceId: "space-production",
    strictOrder: base.strictOrder,
    statuses: base.statuses,
  });
  expect(custom.statusCode, custom.body).toBe(200);
  const oldId = custom.json<StatusScheme>().statuses.find((s) => s.name === "Backlog")!.id;
  const newId = base.statuses.find((s) => s.name === "Backlog")!.id;
  expect(oldId).not.toBe(newId);
  const created = await mutate("POST", "/api/v1/boards", { spaceId: "space-production", name: "Detached", query: "" });
  expect(created.statusCode, created.body).toBe(201);
  const boardPath = "/api/v1/boards/" + created.json().id;
  const label = "Backlog · Task";
  const saved = await mutate("PUT", boardPath + "/zones", {
    zones: [
      {
        id: "work",
        name: "Work",
        parentId: null,
        statuses: [label],
        bindings: [{ label, ids: [oldId], groupLabel: "Backlog" }],
      },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const template = await mutate("POST", boardPath + "/templates", { name: "Reusable split" });
  expect(template.statusCode, template.body).toBe(201);
  const reset = await mutate("DELETE", schemePath + "?spaceId=space-production", undefined);
  expect(reset.statusCode, reset.body).toBe(200);
  for (const spaceId of ["space-production", null]) {
    const copy = await mutate("POST", "/api/v1/board-templates/" + template.json().id + "/instantiate", {
      spaceId,
      name: "New copy",
      requestId: spaceId ?? "personal",
    });
    expect(copy.statusCode, copy.body).toBe(201);
    expect(copy.json().zones[0].bindings).toEqual([
      expect.objectContaining({ label, ids: [newId], groupLabel: "Backlog" }),
    ]);
  }
});
