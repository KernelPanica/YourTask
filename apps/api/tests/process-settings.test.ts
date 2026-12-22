import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppNotification, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let anna: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => app.close());
const send = async (user: Client, method: string, url: string, body: unknown) => {
  const response = await user.request(method, url, body, await csrf(user));
  return { status: response.statusCode, body: response.json() as Ticket & { code?: string } };
};
const fresh = async (key: string) => (await admin.request("GET", `/api/v1/tickets/${key}`)).json() as Ticket;

test("frozen requirements require an authorized reasoned action, preserve history and notify assignees", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json().items as {
    id: string;
    catalog?: { username?: string };
  }[];
  const annaId = people.find((person) => person.catalog?.username === "anna")!.id;
  let ticket = (
    await send(admin, "POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Frozen requirements",
    })
  ).body;
  ticket = (
    await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      description: "Original",
      checklist: [{ id: "acceptance", text: "Original criterion", done: false }],
      people: { assigneeIds: [annaId] },
    })
  ).body;
  await app.db.prepare("UPDATE tickets SET status_id = 'status-story-discovery-done' WHERE id = ?").run(ticket.id);
  const direct = await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    description: "Bypass",
  });
  expect(direct.status).toBe(409);
  const structural = await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    checklist: [{ id: "acceptance", text: "Changed", done: true }],
  });
  expect(structural.status).toBe(409);
  const checked = await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    checklist: [{ id: "acceptance", text: "Original criterion", done: true }],
  });
  expect(checked.status).toBe(200);
  ticket = await fresh(ticket.key);
  const denied = await send(anna, "POST", `/api/v1/tickets/${ticket.key}/change-requirements`, {
    version: ticket.version,
    description: "Changed",
    reason: "New scope",
  });
  expect(denied.status).toBe(403);
  expect(
    (
      await send(admin, "POST", `/api/v1/tickets/${ticket.key}/change-requirements`, {
        version: ticket.version,
        description: "Changed",
        reason: " ",
      })
    ).status,
  ).toBe(400);
  const changed = await send(admin, "POST", `/api/v1/tickets/${ticket.key}/change-requirements`, {
    version: ticket.version,
    description: "Changed",
    reason: "New scope",
  });
  expect(changed.status).toBe(200);
  expect(changed.body.description).toBe("Changed");
  expect(
    await app.db
      .prepare(
        "SELECT source_detail FROM ticket_history WHERE ticket_id = ? AND field = 'description' ORDER BY id DESC LIMIT 1",
      )
      .get(ticket.id),
  ).toEqual({ source_detail: "requirements:New scope" });
  const notifications = (await anna.request("GET", "/api/v1/notifications")).json().items as AppNotification[];
  expect(notifications.find((item) => item.kind === "requirements_changed")).toMatchObject({
    entries: [{ excerpt: "New scope" }],
  });
  expect(
    (
      await send(admin, "POST", `/api/v1/tickets/${ticket.key}/change-requirements`, {
        version: ticket.version,
        description: "Stale",
        reason: "Old version",
      })
    ).status,
  ).toBe(409);
});

test("entering Test notifies its tester even without a watcher subscription", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json().items as {
    id: string;
    catalog?: { username?: string };
  }[];
  const annaId = people.find((person) => person.catalog?.username === "anna")!.id;
  let ticket = (
    await send(admin, "POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Test responsibility",
    })
  ).body;
  ticket = (
    await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      values: { due_date: "2030-01-01" },
      people: { testerId: annaId },
    })
  ).body;
  const moved = await send(admin, "POST", `/api/v1/tickets/${ticket.key}/transition`, {
    version: ticket.version,
    statusId: "status-story-test",
  });
  expect(moved.status).toBe(200);
  const notifications = (await anna.request("GET", "/api/v1/notifications")).json().items as AppNotification[];
  expect(notifications.find((item) => item.kind === "status_action_required")).toMatchObject({
    entries: [{ to: "Test" }],
  });
});

test("the starter bug report and bug decision affect the story's Done entry", async () => {
  const people = (await admin.request("GET", "/api/v1/people")).json().items as {
    id: string;
    catalog?: { username?: string };
  }[];
  const annaId = people.find((person) => person.catalog?.username === "anna")!.id;
  const create = async (typeId: string, title: string) =>
    (await send(admin, "POST", "/api/v1/tickets", { spaceId: "space-production", typeId, title })).body;
  const story = await create("type-story", "Camera feature");
  const bug = await create("type-bug", "Camera jumps");
  const bugPath = `/api/v1/tickets/${bug.key}`;
  const storyPath = `/api/v1/tickets/${story.key}`;
  expect((await send(admin, "POST", `${storyPath}/links`, { typeId: "link-causes", targetKey: bug.key })).status).toBe(
    200,
  );
  await send(admin, "PATCH", bugPath, { version: (await fresh(bug.key)).version, people: { assigneeIds: [annaId] } });
  const tryBug = async () =>
    send(admin, "POST", `${bugPath}/transition`, {
      version: (await fresh(bug.key)).version,
      statusId: "status-bug-to-do",
    });
  expect((await tryBug()).body.code).toBe("transition_blocked");
  await send(admin, "PATCH", bugPath, {
    version: (await fresh(bug.key)).version,
    description: [
      "## Краткое описание\nКамера дёргается.",
      "## Шаги воспроизведения\n1. Сменить героя.",
      "## Ожидаемый результат\nПлавный переход.",
      "## Фактический результат\nКамера прыгает.",
      "## Материалы\nСборка 21.",
    ].join("\n\n"),
  });
  expect((await tryBug()).status).toBe(200);
  await send(admin, "PATCH", storyPath, {
    version: (await fresh(story.key)).version,
    people: { testerId: annaId },
  });
  expect((await send(anna, "POST", `${storyPath}/comments`, { body: "Проверено." })).status).toBe(201);
  const finish = async () =>
    send(admin, "POST", `${storyPath}/transition`, {
      version: (await fresh(story.key)).version,
      statusId: "status-story-done",
      outcome: "done",
    });
  expect((await finish()).body.code).toBe("transition_blocked");
  await send(admin, "PATCH", bugPath, {
    version: (await fresh(bug.key)).version,
    values: { bug_decision: "field-bug-decision-before" },
  });
  expect((await finish()).body.code).toBe("transition_blocked");
  await send(admin, "PATCH", bugPath, {
    version: (await fresh(bug.key)).version,
    values: { bug_decision: "field-bug-decision-later" },
  });
  expect((await finish()).status).toBe(200);
});

test("a space administrator edits that space's scheme without changing the shared default", async () => {
  const path = "/api/v1/ticket-types/type-story/scheme";
  const defaults = (await admin.request("GET", path)).json() as {
    strictOrder: boolean;
    statuses: { id: string; name: string; requirements: unknown[] }[];
  };
  const statuses = defaults.statuses.map(({ id, ...status }) =>
    status.name === "To Do" ? { ...status, requirements: [] } : status,
  );
  const config = { statuses, strictOrder: defaults.strictOrder };
  expect((await send(anna, "PUT", path, { ...config, spaceId: "space-production" })).status).toBe(403);
  const { user } = (await anna.request("GET", "/api/v1/me")).json() as { user: { id: string } };
  expect(
    (
      await send(admin, "POST", "/api/v1/access/grants", {
        subject: { kind: "person", id: user.id },
        place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
        profileId: "profile-space-admin",
      })
    ).status,
  ).toBe(201);
  expect((await send(anna, "PUT", path, config)).status).toBe(403);
  expect((await send(anna, "PUT", path, { ...config, spaceId: "space-production" })).status).toBe(200);
  const own = (await anna.request("GET", `${path}?spaceId=space-production`)).json() as typeof defaults;
  expect(own.statuses.find(({ name }) => name === "To Do")?.requirements).toEqual([]);
  const shared = (await admin.request("GET", path)).json() as typeof defaults;
  expect(shared.statuses.find(({ name }) => name === "To Do")?.requirements).toEqual(
    defaults.statuses.find(({ name }) => name === "To Do")?.requirements,
  );
});
