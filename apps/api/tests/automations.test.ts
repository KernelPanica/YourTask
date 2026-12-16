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
  space = (await (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>()).items.find(
    (item) => item.slug === "test",
  )!;
  type = (await (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>()).items.find(
    (item) => item.key === "task",
  )!;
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
  expect(response.statusCode).toBe(201);
  return response.json<{ id: string; authorId: string }>();
}
function revokeConfigure() {
  for (const profile of app.db.prepare("SELECT id, rights FROM access_profiles").all() as {
    id: string;
    rights: string;
  }[]) {
    const rights = JSON.parse(profile.rights);
    delete rights.configure;
    app.db.prepare("UPDATE access_profiles SET rights=? WHERE id=?").run(JSON.stringify(rights), profile.id);
  }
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
  runAutomations(app.db, "YT", created.id, "ticket_created", `${created.id}:created`);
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
  const item = await rule();
  app.db.prepare("UPDATE users SET role='member' WHERE id=?").run(item.authorId);
  revokeConfigure();
  const created = await ticket();
  expect(app.db.prepare("SELECT id FROM ticket_comments WHERE ticket_id=?").all(created.id)).toHaveLength(0);
  expect(app.db.prepare("SELECT result, detail FROM automation_runs WHERE rule_id=?").get(item.id)).toEqual({
    result: "failed",
    detail: "forbidden",
  });
  expect(
    app.db.prepare("SELECT id FROM automation_runs WHERE rule_id IN (?, ?)").all(disabled.id, unmatched.id),
  ).toHaveLength(0);
});
test("rule management requires permission, validates actions and keeps space isolation", async () => {
  const item = await rule();
  revokeConfigure();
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

test("deactivated action target fails safely without blocking ticket creation", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json<{ items: { id: string }[] }>();
  const target = people.items.find(
    (person) =>
      person.id !== (app.db.prepare("SELECT id FROM users WHERE role='superadmin'").get() as { id: string }).id,
  )!;
  const item = await rule({ action: { kind: "assign", assigneeId: target.id } });
  app.db.prepare("UPDATE users SET deactivated_at=? WHERE id=?").run(Date.now(), target.id);
  const created = await ticket();
  expect(created.people.assignees).toHaveLength(0);
  const run = app.db.prepare("SELECT result FROM automation_runs WHERE rule_id=?").get(item.id);
  expect(run).toEqual({ result: "failed" });
});

test("profile lens cannot persist a rule that would later run with the account's broader rights", async () => {
  const switched = await send("PUT", "/api/v1/me/lens", { kind: "profile", id: "profile-space-admin" });
  expect(switched.statusCode).toBe(204);
  const response = await send("POST", base(), {
    name: "Lens rule",
    enabled: true,
    event: "ticket_created",
    conditions: {},
    action: { kind: "comment", body: "x" },
  });
  expect(response.statusCode).toBe(403);
  expect(app.db.prepare("SELECT id FROM automation_rules").all()).toHaveLength(0);
});
