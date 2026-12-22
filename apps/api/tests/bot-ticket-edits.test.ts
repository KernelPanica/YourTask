import { makeReader } from "./scenario-rights.js";
import { revokeManagement } from "./role-fixtures.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

const credentials = "/api/v1/me/bot-ticket-credentials";
const plans = "/api/v1/integrations/bot/ticket-plans";
const browserPlans = "/api/v1/me/bot-ticket-plans";
const operations = "/api/v1/integrations/bot/ticket-operations";

interface Plan {
  id: string;
  revision: string;
  subject: string;
  client: string;
  ticketKey: string;
  expectedVersion: number;
  kind: "edit" | "undo";
  status: string;
  diff: { field: string; before: string; after: string }[];
}
interface Preview {
  plan: Plan;
  executionToken: string;
  confirmationPath: string;
}
interface Receipt {
  operationId: string;
  ticketKey: string;
  version: number;
  kind: "edit" | "undo";
}

let app: FastifyInstance;
let admin: Client;
let anna: Client;
let ben: Client;
let annaId: string;
let annaSubject: string;
let annaTeamId: string;

beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  ben = (await signIn(app, { login: "ben" })).user;
  annaId = (await anna.request("GET", "/api/v1/me")).json().user.id as string;
  annaSubject = (
    (await app.db.prepare("SELECT yourspace_subject FROM users WHERE id = ?").get(annaId)) as {
      yourspace_subject: string;
    }
  ).yourspace_subject;
  const team = await mutate(admin, "POST", "/api/v1/feature-teams", { name: "Team Anna", memberIds: [annaId] });
  expect(team.statusCode).toBe(201);
  annaTeamId = (team.json() as { id: string }).id;
  const profile = await mutate(admin, "POST", "/api/v1/access/profiles", {
    name: "Bot ticket editing",
    rights: { view: ["all"], edit: ["all"] },
  });
  expect(profile.statusCode).toBe(201);
  const grant = await mutate(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id: annaId },
    place: { spaceId: "space-production", branchKey: null, fieldKey: "team", fieldValue: annaTeamId },
    profileId: profile.json().id,
  });
  expect(grant.statusCode).toBe(201);
});
afterEach(async () => app?.close());

async function mutate(user: Client, method: string, url: string, payload?: unknown) {
  return user.request(method, url, payload, await csrf(user));
}

async function makeTicket() {
  const response = await mutate(admin, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Original card",
  });
  expect(response.statusCode).toBe(201);
  const ticket = response.json() as Ticket;
  const assigned = await mutate(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    values: { team: annaTeamId },
  });
  expect(assigned.statusCode).toBe(200);
  return assigned.json() as Ticket;
}

async function issue(user: Client) {
  const response = await mutate(user, "POST", credentials);
  expect(response.statusCode).toBe(201);
  expect(response.headers["cache-control"]).toContain("no-store");
  const body = response.json() as { token: string; client: string; scope: string; expiresAt: string };
  expect(body).toMatchObject({ scope: "tickets:preview", client: "ys-ai-telegram" });
  expect(body.token.length).toBeGreaterThan(24);
  expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
  return body.token;
}

async function bearer(method: "GET" | "POST", url: string, token: string, payload?: unknown, idempotencyKey?: string) {
  return app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function preview(
  token: string,
  ticket: Ticket,
  changes: { title?: string; description?: string; priority?: string } = { title: "Revised card" },
) {
  const response = await bearer("POST", plans, token, {
    ticketKey: ticket.key,
    expectedVersion: ticket.version,
    changes,
  });
  expect(response.statusCode).toBe(201);
  expect(response.headers["cache-control"]).toContain("no-store");
  return response.json() as Preview;
}

async function confirm(user: Client, plan: Plan) {
  return mutate(user, "POST", `${browserPlans}/${plan.id}/confirm`, { revision: plan.revision });
}

async function apply(prepared: Preview, key: string) {
  return bearer("POST", `${plans}/${prepared.plan.id}/apply`, prepared.executionToken, undefined, key);
}

test("the bot resolves an editable ticket version without receiving the card's private content", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const path = `/api/v1/integrations/bot/tickets/${ticket.key}`;
  expect((await anna.request("GET", path)).statusCode).toBe(401);
  const current = await bearer("GET", path, token);
  expect(current.statusCode).toBe(200);
  expect(current.json()).toEqual({ ticketKey: ticket.key, version: ticket.version });

  const changed = await mutate(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    description: "Private current description",
  });
  expect(changed.statusCode).toBe(200);
  const conflict = await bearer("POST", plans, token, {
    ticketKey: ticket.key,
    expectedVersion: ticket.version,
    changes: { title: "Proposed" },
  });
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json()).toMatchObject({
    code: "version_conflict",
    current: { key: ticket.key, version: ticket.version + 1 },
  });
  expect(conflict.body).not.toContain("Private current description");
});

test("a viewer without edit rights cannot prepare a plan or resolve an editable version", async () => {
  const benId = (await ben.request("GET", "/api/v1/me")).json().user.id;
  await revokeManagement(admin, benId, "profile-team-pm");
  await makeReader(app, benId);
  const ticket = await makeTicket();
  const viewer = await ben.request("GET", `/api/v1/tickets/${ticket.key}`);
  expect(viewer.statusCode).toBe(200);
  expect((viewer.json() as Ticket).permissions.edit).toBe(false);
  const token = await issue(ben);
  expect((await bearer("GET", `/api/v1/integrations/bot/tickets/${ticket.key}`, token)).statusCode).toBe(403);
  const proposal = await bearer("POST", plans, token, {
    ticketKey: ticket.key,
    expectedVersion: ticket.version,
    changes: { title: "Not allowed" },
  });
  expect(proposal.statusCode).toBe(403);
});

test("edit requires the owner's separate confirmation and apply is idempotent; undo is independently confirmed", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const changes = { title: "Revised card", description: "New description", priority: "high" };
  const proposal = await preview(token, ticket, changes);
  expect(proposal.confirmationPath).toContain(proposal.plan.id);
  expect(proposal.executionToken).not.toBe(token);
  expect(proposal.plan).toMatchObject({
    kind: "edit",
    client: "ys-ai-telegram",
    subject: annaSubject,
    ticketKey: ticket.key,
    expectedVersion: ticket.version,
    status: "pending",
  });
  expect(proposal.plan.diff).toEqual(
    expect.arrayContaining([
      { field: "title", before: ticket.title, after: changes.title },
      { field: "description", before: ticket.description, after: changes.description },
      { field: "priority", before: ticket.priority, after: changes.priority },
    ]),
  );
  const unchanged = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json() as Ticket;
  expect(unchanged).toMatchObject({ title: ticket.title, version: ticket.version });
  expect((await apply(proposal, "edit-1")).statusCode).toBe(409);
  expect((await bearer("POST", `${plans}/${proposal.plan.id}/apply`, token, undefined, "edit-1")).statusCode).toBe(401);
  expect(
    (await bearer("POST", `${browserPlans}/${proposal.plan.id}/confirm`, token, { revision: proposal.plan.revision }))
      .statusCode,
  ).toBe(401);
  expect(
    (await anna.request("POST", `${browserPlans}/${proposal.plan.id}/confirm`, { revision: proposal.plan.revision }))
      .statusCode,
  ).toBe(403);
  expect((await confirm(anna, proposal.plan)).statusCode).toBe(200);

  const applied = await apply(proposal, "edit-1");
  expect(applied.statusCode).toBe(200);
  const receipt = applied.json() as Receipt;
  expect(receipt).toMatchObject({ ticketKey: ticket.key, kind: "edit" });
  expect(receipt.version).toBeGreaterThan(ticket.version);
  expect((await apply(proposal, "edit-1")).json()).toEqual(receipt);
  expect((await apply(proposal, "other-key")).statusCode).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    ...changes,
    version: receipt.version,
  });

  const undoResponse = await bearer("POST", `${operations}/${receipt.operationId}/undo/preview`, token);
  expect(undoResponse.statusCode).toBe(201);
  const undo = undoResponse.json() as Preview;
  expect(undo.plan).toMatchObject({
    kind: "undo",
    ticketKey: ticket.key,
    expectedVersion: receipt.version,
    status: "pending",
  });
  expect((await apply(undo, "undo-1")).statusCode).toBe(409);
  expect((await confirm(anna, undo.plan)).statusCode).toBe(200);
  const undone = await apply(undo, "undo-1");
  expect(undone.statusCode).toBe(200);
  expect(undone.json()).toMatchObject({ kind: "undo", ticketKey: ticket.key });
  expect((await apply(undo, "undo-1")).json()).toEqual(undone.json());
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    title: ticket.title,
    description: ticket.description,
    priority: ticket.priority,
  });
});

test("preview scope cannot confirm, inspect, or execute another account's plan", async () => {
  const ticket = await makeTicket();
  const annaToken = await issue(anna);
  const benToken = await issue(ben);
  const proposal = await preview(annaToken, ticket);
  expect((await ben.request("GET", `${browserPlans}/${proposal.plan.id}`)).statusCode).toBe(404);
  expect((await confirm(ben, proposal.plan)).statusCode).toBe(404);
  expect((await bearer("GET", `${plans}/${proposal.plan.id}`, benToken)).statusCode).toBe(404);
  expect((await bearer("GET", `${plans}/${proposal.plan.id}`, annaToken)).json()).toMatchObject({
    id: proposal.plan.id,
  });
  expect((await bearer("POST", `${plans}/${proposal.plan.id}/apply`, benToken, undefined, "evil")).statusCode).toBe(
    401,
  );
  expect((await confirm(anna, { ...proposal.plan, revision: "wrong-revision" })).statusCode).toBe(409);
});

test("execution credentials are bound to one immutable plan", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const first = await preview(token, ticket, { title: "First proposal" });
  const second = await preview(token, ticket, { title: "Second proposal" });
  expect((await confirm(anna, first.plan)).statusCode).toBe(200);
  expect((await confirm(anna, second.plan)).statusCode).toBe(200);
  expect(
    (await bearer("POST", `${plans}/${second.plan.id}/apply`, first.executionToken, undefined, "wrong-plan"))
      .statusCode,
  ).toBe(401);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    title: ticket.title,
    version: ticket.version,
  });
});

test("credentials require CSRF and active linked identity, and rotation or revocation invalidates existing plans", async () => {
  expect((await app.inject({ method: "POST", url: credentials })).statusCode).toBe(401);
  expect((await anna.request("POST", credentials)).statusCode).toBe(403);
  const token = await issue(anna);
  const stored = (await app.db
    .prepare("SELECT token_hash FROM bot_ticket_credentials WHERE user_id = ?")
    .get(annaId)) as {
    token_hash: string;
  };
  expect(stored.token_hash).not.toContain(token);
  const ticket = await makeTicket();
  const proposal = await preview(token, ticket);
  const rotated = await issue(anna);
  expect(rotated).not.toBe(token);
  expect((await bearer("GET", `${plans}/${proposal.plan.id}`, token)).statusCode).toBe(401);
  expect((await apply(proposal, "rotated-key")).statusCode).toBe(401);
  const next = await preview(rotated, ticket);
  expect((await mutate(anna, "DELETE", credentials)).statusCode).toBe(204);
  expect((await bearer("GET", `${plans}/${next.plan.id}`, rotated)).statusCode).toBe(401);
  expect((await apply(next, "revoked-key")).statusCode).toBe(401);
  await app.db.prepare("UPDATE users SET yourspace_subject = NULL WHERE id = ?").run(annaId);
  expect((await mutate(anna, "POST", credentials)).statusCode).toBe(403);
});

test("notification credentials cannot be used to create or apply a ticket plan", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const proposal = await preview(token, ticket);
  const response = await mutate(anna, "POST", "/api/v1/me/bot-notification-credentials");
  expect(response.statusCode).toBe(201);
  const notificationToken = (response.json() as { token: string }).token;
  expect(
    (
      await bearer("POST", plans, notificationToken, {
        ticketKey: ticket.key,
        expectedVersion: ticket.version,
        changes: { title: "Not allowed" },
      })
    ).statusCode,
  ).toBe(401);
  expect((await confirm(anna, proposal.plan)).statusCode).toBe(200);
  expect(
    (await bearer("POST", `${plans}/${proposal.plan.id}/apply`, notificationToken, undefined, "wrong-scope"))
      .statusCode,
  ).toBe(401);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    title: ticket.title,
    version: ticket.version,
  });
});

test("expired credentials and plans reject every step", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const proposal = await preview(token, ticket);
  await app.db.prepare("UPDATE bot_ticket_plans SET expires_at = ? WHERE id = ?").run(Date.now() - 1, proposal.plan.id);
  expect((await confirm(anna, proposal.plan)).statusCode).toBe(409);
  expect([401, 409]).toContain((await apply(proposal, "expired-plan")).statusCode);
  await app.db
    .prepare("UPDATE bot_ticket_credentials SET expires_at = ? WHERE user_id = ?")
    .run(Date.now() - 1, annaId);
  expect((await bearer("GET", `${plans}/${proposal.plan.id}`, token)).statusCode).toBe(401);
});

test("stale versions prevent confirmation and apply, preserving the later edit", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const first = await preview(token, ticket);
  const edit = await mutate(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    title: "Another person's edit",
  });
  expect(edit.statusCode).toBe(200);
  expect((await confirm(anna, first.plan)).statusCode).toBe(409);

  const updated = edit.json() as Ticket;
  const second = await preview(token, updated);
  expect((await confirm(anna, second.plan)).statusCode).toBe(200);
  const next = await mutate(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: updated.version,
    title: "Another later edit",
  });
  expect(next.statusCode).toBe(200);
  expect((await apply(second, "stale-apply")).statusCode).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    title: "Another later edit",
  });
});

test("undo refuses a card changed after the edit, and does not overwrite that change", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const proposal = await preview(token, ticket);
  expect((await confirm(anna, proposal.plan)).statusCode).toBe(200);
  const applied = await apply(proposal, "first-edit");
  expect(applied.statusCode).toBe(200);
  const receipt = applied.json() as Receipt;
  const undoResponse = await bearer("POST", `${operations}/${receipt.operationId}/undo/preview`, token);
  expect(undoResponse.statusCode).toBe(201);
  const undo = undoResponse.json() as Preview;
  expect((await confirm(anna, undo.plan)).statusCode).toBe(200);
  const changed = await mutate(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: receipt.version,
    title: "Later independent change",
  });
  expect(changed.statusCode).toBe(200);
  expect((await apply(undo, "stale-undo")).statusCode).toBe(409);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({
    title: "Later independent change",
  });
});

test("loss of visibility after approval prevents apply and private state is not returned", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const proposal = await preview(token, ticket);
  expect((await confirm(anna, proposal.plan)).statusCode).toBe(200);
  const hidden = await mutate(admin, "PUT", `/api/v1/tickets/${ticket.key}/visibility`, {
    version: ticket.version,
    visibility: "hidden",
    allow: [],
  });
  expect(hidden.statusCode).toBe(200);
  const denied = await apply(proposal, "access-lost");
  expect([403, 404, 409]).toContain(denied.statusCode);
  expect(denied.body).not.toContain(ticket.title);
  expect((await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json()).toMatchObject({ title: ticket.title });
});

test("private plan contents cannot be retrieved or approved after access is removed", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  const proposal = await preview(token, ticket, { description: "Private proposed description" });
  const hidden = await mutate(admin, "PUT", `/api/v1/tickets/${ticket.key}/visibility`, {
    version: ticket.version,
    visibility: "hidden",
    allow: [],
  });
  expect(hidden.statusCode).toBe(200);
  for (const response of [
    await anna.request("GET", `${browserPlans}/${proposal.plan.id}`),
    await bearer("GET", `${plans}/${proposal.plan.id}`, token),
    await confirm(anna, proposal.plan),
  ]) {
    expect([403, 404]).toContain(response.statusCode);
    expect(response.body).not.toContain("Private proposed description");
    expect(response.body).not.toContain(ticket.title);
  }
});

test("only title, description and priority can be planned, and a plan expires rather than being confirmed by a flag", async () => {
  const ticket = await makeTicket();
  const token = await issue(anna);
  for (const changes of [{ statusId: "done" }, { tags: ["unapproved"] }, { title: "Test", confirmed: true }]) {
    expect(
      (await bearer("POST", plans, token, { ticketKey: ticket.key, expectedVersion: ticket.version, changes }))
        .statusCode,
    ).toBe(400);
  }
  expect(
    (
      await bearer("POST", plans, token, {
        ticketKey: ticket.key,
        expectedVersion: ticket.version,
        changes: { title: "Test" },
        confirmed: true,
      })
    ).statusCode,
  ).toBe(400);
});
