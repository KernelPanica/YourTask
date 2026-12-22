import { findSeries, mapSeries } from "../src/db/series.js";
import { ticketService } from "../src/tickets/service.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Space, Ticket, TicketType, StatusScheme } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { runAutomations } from "../src/automations/service.js";
let app: FastifyInstance;
let admin: Client;
let space: Space;
let type: TicketType;
afterEach(async () => app?.close());
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  space = (await admin.request("GET", "/api/v1/spaces"))
    .json<{ items: Space[] }>()
    .items.find((item) => item.slug === "test")!;
  type = (await admin.request("GET", "/api/v1/ticket-types"))
    .json<{ items: TicketType[] }>()
    .items.find((item) => item.key === "task")!;
});
async function send(method: string, url: string, body: unknown) {
  return admin.request(method, url, body, await csrf(admin));
}
const base = () => `/api/v1/spaces/${space.id}/automations`;
async function rule(extra = {}) {
  const response = await send("POST", base(), {
    name: "Welcome",
    enabled: true,
    event: "ticket_created",
    conditions: { typeId: type.id },
    action: { kind: "comment", body: "Created automatically" },
    ...extra,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ id: string; authorId: string }>();
}
async function updateSpaceAdminRights(update: (rights: Record<string, string[]>) => void) {
  const profile = (await app.db.prepare("SELECT rights FROM access_profiles WHERE id='profile-space-admin'").get()) as {
    rights: string;
  };
  const rights = JSON.parse(profile.rights) as Record<string, string[]>;
  update(rights);
  await app.db
    .prepare("UPDATE access_profiles SET rights=? WHERE id='profile-space-admin'")
    .run(JSON.stringify(rights));
}
async function revokeAutomation() {
  await updateSpaceAdminRights((rights) => {
    delete rights.automation;
  });
}
async function ticket() {
  const response = await send("POST", "/api/v1/tickets", {
    spaceId: space.id,
    typeId: type.id,
    title: "Automation test",
  });
  expect(response.statusCode).toBe(201);
  return response.json<Ticket>();
}
test("created rule adds one comment, retains author/source and deduplicates replay", async () => {
  const item = await rule();
  const created = await ticket();
  await runAutomations(app.db, "YT", created.id, "ticket_created", `${created.id}:created`, (source) =>
    ticketService(app.db, "YT", source),
  );
  const comments = (await admin.request("GET", `/api/v1/tickets/${created.key}/comments`)).json<{
    items: { body: string; author: { id: string } }[];
  }>();
  expect(comments.items).toHaveLength(1);
  expect(comments.items[0]?.body).toBe("Created automatically");
  expect(comments.items[0]?.author.id).toBe(item.authorId);
  const history = (await admin.request("GET", `/api/v1/tickets/${created.key}/history`)).json<{
    items: { source: string; sourceDetail: string }[];
  }>();
  expect(history.items.some((entry) => entry.source === "rule" && entry.sourceDetail.includes(item.id))).toBe(true);
  const runs = (await admin.request("GET", `${base()}/${item.id}/runs`)).json().items;
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ ticketKey: created.key, actorId: item.authorId, result: "applied" });
});
test("status change triggers assignment without recursion and ignores title-only edits", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json<{ items: { id: string }[] }>();
  const assigneeId = people.items[0]!.id;
  const item = await rule({ event: "status_changed", action: { kind: "assign", assigneeId } });
  const created = await ticket();
  const scheme = (
    await admin.request("GET", `/api/v1/ticket-types/${type.id}/scheme?spaceId=${space.id}`)
  ).json<StatusScheme>();
  const transitioned = await send("POST", `/api/v1/tickets/${created.key}/transition`, {
    version: created.version,
    statusId: scheme.statuses[1]!.id,
  });
  expect(transitioned.statusCode).toBe(200);
  const current = transitioned.json<Ticket>();
  expect(current.people.assignees.map((person) => person.id)).toEqual([assigneeId]);
  const history = (await admin.request("GET", `/api/v1/tickets/${created.key}/history`)).json<{
    items: { field: string; source: string }[];
  }>();
  expect(history.items.some((entry) => entry.field === "people.assignees" && entry.source === "rule")).toBe(true);
  await send("PATCH", `/api/v1/tickets/${created.key}`, { version: current.version, title: "Renamed" });
  expect((await admin.request("GET", `${base()}/${item.id}/runs`)).json().items).toHaveLength(1);
});
test("disabled and unmatched rules do nothing; current author permissions are rechecked", async () => {
  const disabled = await rule({ enabled: false });
  const unmatched = await rule({ conditions: { tag: "missing-tag" } });
  const item = await rule({ additionalActions: [{ kind: "priority", priority: "high" }] });
  await app.db.prepare("UPDATE users SET role='member' WHERE id=?").run(item.authorId);
  await revokeAutomation();
  const created = await ticket();
  expect(await app.db.prepare("SELECT id FROM ticket_comments WHERE ticket_id=?").all(created.id)).toHaveLength(0);
  expect(await app.db.prepare("SELECT result, detail FROM automation_runs WHERE rule_id=?").get(item.id)).toEqual({
    result: "failed",
    detail: "forbidden",
  });
  expect(
    await app.db.prepare("SELECT id FROM automation_runs WHERE rule_id IN (?, ?)").all(disabled.id, unmatched.id),
  ).toHaveLength(0);
});
test("rule management requires automation permission, validates actions and keeps space isolation", async () => {
  const item = await rule();
  await revokeAutomation();
  const member = (await signIn(app, { login: "anna" })).user;
  expect((await member.request("GET", base())).statusCode).toBe(403);
  expect(
    (
      await send("POST", base(), {
        name: "bad",
        enabled: true,
        event: "ticket_created",
        conditions: {},
        action: { kind: "comment", body: " " },
      })
    ).statusCode,
  ).toBe(400);
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>();
  const other = spaces.items.find((candidate) => candidate.id !== space.id)!;
  expect(
    (
      await send("PUT", `/api/v1/spaces/${other.id}/automations/${item.id}`, {
        name: "wrong",
        enabled: false,
        event: "ticket_created",
        conditions: {},
        action: { kind: "comment", body: "x" },
      })
    ).statusCode,
  ).toBe(404);
});

test("configure-only users are denied while automation-only users can manage rules and read runs", async () => {
  const item = await rule();
  const member = (await signIn(app, { login: "anna" })).user;
  const input = {
    name: "Dedicated permission",
    enabled: true,
    event: "ticket_created",
    conditions: {},
    action: { kind: "comment", body: "Allowed by automation permission" },
  };
  await updateSpaceAdminRights((rights) => {
    rights.configure = ["all"];
    delete rights.automation;
  });
  expect((await member.request("GET", base())).statusCode).toBe(403);
  expect((await member.request("POST", base(), input, await csrf(member))).statusCode).toBe(403);
  expect((await member.request("PUT", `${base()}/${item.id}`, input, await csrf(member))).statusCode).toBe(403);
  expect((await member.request("GET", `${base()}/${item.id}/runs`)).statusCode).toBe(403);

  await updateSpaceAdminRights((rights) => {
    delete rights.configure;
    rights.automation = ["all"];
  });
  expect((await member.request("GET", base())).statusCode).toBe(200);
  expect((await member.request("POST", base(), input, await csrf(member))).statusCode).toBe(201);
  expect((await member.request("PUT", `${base()}/${item.id}`, input, await csrf(member))).statusCode).toBe(200);
  expect((await member.request("GET", `${base()}/${item.id}/runs`)).statusCode).toBe(200);
});

test("deactivated action target fails safely without blocking ticket creation", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json<{ items: { id: string }[] }>();
  const target = (await findSeries(
    people.items,
    async (person) =>
      person.id !== ((await app.db.prepare("SELECT id FROM users WHERE role='superadmin'").get()) as { id: string }).id,
  ))!;
  const item = await rule({ action: { kind: "assign", assigneeId: target.id } });
  await app.db.prepare("UPDATE users SET deactivated_at=? WHERE id=?").run(Date.now(), target.id);
  const created = await ticket();
  expect(created.people.assignees).toHaveLength(0);
  const run = await app.db.prepare("SELECT result FROM automation_runs WHERE rule_id=?").get(item.id);
  expect(run).toEqual({ result: "failed" });
});

test("a member cannot create an automation rule", async () => {
  const member = (await signIn(app, { login: "anna" })).user;
  const response = await member.request(
    "POST",
    "/api/v1/spaces/space-production/automations",
    {
      name: "Denied rule",
      enabled: true,
      event: "ticket_created",
      conditions: {},
      action: { kind: "comment", body: "x" },
    },
    await csrf(member),
  );
  expect(response.statusCode).toBe(403);
  expect(await app.db.prepare("SELECT id FROM automation_rules").all()).toHaveLength(0);
});

test("legacy JSON and response retain the original single-action shape", async () => {
  const item = await rule();
  const stored = (await app.db.prepare("SELECT action FROM automation_rules WHERE id=?").get(item.id)) as {
    action: string;
  };
  expect(JSON.parse(stored.action)).toEqual({ kind: "comment", body: "Created automatically" });
  const response = (await admin.request("GET", base())).json().items[0];
  expect(response).not.toHaveProperty("additionalActions");
});

test("ordered actions update priority, tags, assignees and watchers and deduplicate replay", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json<{ items: { id: string }[] }>();
  const target = people.items[0]!.id;
  const additionalActions = [
    { kind: "add_tag", tag: "temporary" },
    { kind: "remove_tag", tag: " TEMPORARY " },
    { kind: "add_tag", tag: "automated" },
    { kind: "assign", assigneeId: target },
    { kind: "unassign" },
    { kind: "watch", userId: target },
    { kind: "comment", body: "All actions complete" },
  ];
  const item = await rule({ action: { kind: "priority", priority: "high" }, additionalActions });
  expect((await admin.request("GET", base())).json().items[0].additionalActions).toEqual(additionalActions);
  const created = await ticket();
  expect(created.priority).toBe("high");
  expect(created.tags).toEqual(["automated"]);
  expect(created.people.assignees).toEqual([]);
  expect(created.people.watchers.map((person) => person.id)).toContain(target);
  await runAutomations(app.db, "YT", created.id, "ticket_created", `${created.id}:created`, (source) =>
    ticketService(app.db, "YT", source),
  );
  expect(await app.db.prepare("SELECT id FROM ticket_comments WHERE ticket_id=?").all(created.id)).toHaveLength(1);
  expect(await app.db.prepare("SELECT result FROM automation_runs WHERE rule_id=?").get(item.id)).toEqual({
    result: "applied",
  });
});

test("condition modes combine selected fields and unassigned with empty groups matching", async () => {
  const any = await rule({ name: "any", conditions: { match: "any", priority: "highest", unassigned: true } });
  const all = await rule({ name: "all", conditions: { match: "all", priority: "highest", unassigned: true } });
  const none = await rule({ name: "none", conditions: { match: "none", priority: "highest", unassigned: false } });
  const noneFail = await rule({ name: "noneFail", conditions: { match: "none", unassigned: true } });
  const empty = await rule({ name: "empty", conditions: { match: "any" } });
  const created = await ticket();
  const ids = (
    (await app.db.prepare("SELECT rule_id FROM automation_runs WHERE ticket_id=?").all(created.id)) as {
      rule_id: string;
    }[]
  ).map((row) => row.rule_id);
  expect(ids.sort()).toEqual([any.id, none.id, empty.id].sort());
  expect(ids).not.toContain(all.id);
  expect(ids).not.toContain(noneFail.id);
});

test("invalid additional actions, targets and condition operators are rejected", async () => {
  const body = {
    name: "Invalid",
    enabled: true,
    event: "ticket_created",
    conditions: {},
    action: { kind: "unassign" },
  };
  for (const extra of [
    { additionalActions: Array.from({ length: 8 }, () => ({ kind: "unassign" })) },
    { additionalActions: [{ kind: "priority", priority: "urgent" }] },
    { additionalActions: [{ kind: "watch", userId: "missing" }] },
    { additionalActions: [{ kind: "add_tag", tag: " " }] },
    { additionalActions: [{ kind: "unknown" }] },
    { conditions: { match: "invalid" } },
    { conditions: { unassigned: "invalid" } },
  ])
    expect((await send("POST", base(), { ...body, ...extra })).statusCode).toBe(400);
});

test("failure in a later action rolls back comments, ticket edits, history and all notification delivery", async () => {
  const { notifier, TestChannel } = await import("../src/notifications/service.js");
  const channel = new TestChannel();
  notifier(app.db).register(channel);
  const people = (await admin.request("GET", "/api/v1/people")).json<{ items: { id: string }[] }>();
  const actor = ((await app.db.prepare("SELECT id FROM users WHERE role='superadmin'").get()) as { id: string }).id;
  const target = people.items.find((person) => person.id !== actor)!.id;
  const unavailable = people.items.find((person) => person.id !== actor && person.id !== target)!.id;
  const created = await ticket();
  const item = await rule({
    action: { kind: "assign", assigneeId: target },
    additionalActions: [
      { kind: "priority", priority: "highest" },
      { kind: "comment", body: "Must be rolled back" },
      { kind: "watch", userId: unavailable },
    ],
  });
  await app.db.prepare("UPDATE users SET deactivated_at=? WHERE id=?").run(Date.now(), unavailable);
  const tables = ["notifications", "event_queue", "ticket_history"];
  const counts = await mapSeries(
    tables,
    async (table) => await app.db.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
  );
  const deliveries = channel.received.length;
  await runAutomations(app.db, "YT", created.id, "ticket_created", "rollback-direct", (source) =>
    ticketService(app.db, "YT", source),
  );
  const current = (await admin.request("GET", `/api/v1/tickets/${created.key}`)).json<Ticket>();
  expect(current.priority).toBe(created.priority);
  expect(current.version).toBe(created.version);
  expect(current.people.assignees).toEqual(created.people.assignees);
  expect(await app.db.prepare("SELECT id FROM ticket_comments WHERE ticket_id=?").all(created.id)).toHaveLength(0);
  expect(
    await mapSeries(tables, async (table) => await app.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()),
  ).toEqual(counts);
  expect(channel.received).toHaveLength(deliveries);
  expect(await app.db.prepare("SELECT result FROM automation_runs WHERE rule_id=?").get(item.id)).toEqual({
    result: "failed",
  });
  // Exercise the HTTP request notification buffer too: successful creation must not flush failed action events.
  const before = channel.received.length;
  await ticket();
  expect(channel.received).toHaveLength(before);
  await app.db.prepare("UPDATE users SET deactivated_at=NULL WHERE id=?").run(unavailable);
  await runAutomations(app.db, "YT", created.id, "ticket_created", "successful-control", (source) =>
    ticketService(app.db, "YT", source),
  );
  expect(channel.received.length).toBeGreaterThan(before);
  expect(
    await app.db
      .prepare("SELECT result FROM automation_runs WHERE rule_id=? AND event_id=?")
      .get(item.id, "successful-control"),
  ).toEqual({ result: "applied" });
});
