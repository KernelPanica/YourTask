import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  AccessGrant,
  Attachment,
  HistoryEntry,
  Me,
  Space,
  StatusScheme,
  Ticket,
  TicketComment,
  TicketType,
  UploadSession,
} from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let author: Client;
let ticket: Ticket;
let personId: string;
let grantId: string;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 7)]);
const write = async (client: Client, method: string, url: string, body?: unknown, headers = {}) =>
  client.request(method, url, body, { ...(await csrf(client)), ...headers });

async function role(profileId: string) {
  const added = await write(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id: personId },
    place: { spaceId: ticket.spaceId, branchKey: null, fieldKey: null, fieldValue: null },
    profileId,
  });
  expect(added.statusCode, added.body).toBe(201);
  if (grantId) expect((await write(admin, "DELETE", `/api/v1/access/grants/${grantId}`)).statusCode).toBe(204);
  grantId = added.json<AccessGrant>().id;
}

beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  author = (await signIn(app, { login: "anna" })).user;
  personId = (await author.request("GET", "/api/v1/me")).json<Me>().user.id;
  const space = await write(admin, "POST", "/api/v1/spaces", { name: "Content role changes", slug: "content-roles" });
  expect(space.statusCode, space.body).toBe(201);
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>().items;
  const created = await write(admin, "POST", "/api/v1/tickets", {
    spaceId: space.json<Space>().id,
    typeId: types.find((type) => type.key === "bug")!.id,
    title: "Content after role changes",
  });
  expect(created.statusCode, created.body).toBe(201);
  ticket = created.json<Ticket>();
  grantId = "";
  await role("profile-member");
});
afterEach(async () => app?.close());

test("AOS-5230: only explicit permission can close incomplete work, and only approved omissions apply", async () => {
  const path = "/api/v1/tickets/" + ticket.key;
  const read = async () => (await author.request("GET", path)).json<Ticket>();
  const schemePath = "/api/v1/ticket-types/" + ticket.typeId + "/scheme";
  const scheme = (await admin.request("GET", schemePath)).json<StatusScheme>();
  const target = scheme.statuses.find((item) => item.category === "done")!;
  const configure = async (allowEmptyOnCancel: boolean) => {
    const saved = await write(admin, "PUT", schemePath, {
      strictOrder: false,
      statuses: scheme.statuses.map((item) =>
        item.id === target.id
          ? {
              ...item,
              name: "Решено",
              requirements: [
                { kind: "people", role: "customer", allowEmptyOnCancel },
                { kind: "description", allowEmptyOnCancel: true },
                { kind: "comment", role: "tester", outcome: "fixed" },
              ],
            }
          : item,
      ),
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json<StatusScheme>().statuses.find((item) => item.id === target.id)?.requirements).toContainEqual({
      kind: "description",
      allowEmptyOnCancel: true,
    });
  };
  await configure(false);
  const { version } = await read();
  const cancel = (reason = "Неактуально") => write(author, "POST", path + "/cancel", { version, reason });
  const finish = (outcome: string) =>
    write(author, "POST", path + "/transition", {
      version,
      statusId: target.id,
      outcome,
    });
  expect((await read()).permissions).toMatchObject({ status: true, closeWithoutCompletion: false });
  expect((await cancel()).statusCode).toBe(403);
  expect((await finish("cancelled")).statusCode).toBe(400);
  const create = await write(admin, "POST", "/api/v1/access/profiles", {
    name: "Триаж",
    rights: { view: ["all"], status: ["all"], close_without_completion: ["all"] },
  });
  expect(create.statusCode, create.body).toBe(201);
  await role(create.json<{ id: string }>().id);
  expect((await read()).permissions.closeWithoutCompletion).toBe(true);
  const blocked = await cancel();
  expect(blocked.statusCode, blocked.body).toBe(422);
  expect(blocked.json().errors.map((error: { field: string }) => error.field)).toEqual(["people.customer"]);
  await configure(true);
  const ordinary = await finish("fixed");
  expect(ordinary.statusCode, ordinary.body).toBe(422);
  expect(ordinary.json().errors.map((error: { field: string }) => error.field)).toEqual(
    expect.arrayContaining(["description", "people.customer", "comment.tester"]),
  );
  expect((await cancel("  ")).statusCode).toBe(400);
  expect((await read()).version).toBe(version);
  const history = async () => (await admin.request("GET", path + "/history")).json<{ items: HistoryEntry[] }>().items;
  const lastId = Math.max(0, ...(await history()).map((entry) => entry.id));
  const closed = await cancel("  Неактуально  ");
  expect(closed.statusCode, closed.body).toBe(200);
  expect(closed.json<Ticket>()).toMatchObject({
    statusId: target.id,
    outcome: "cancelled",
    cancelReason: "Неактуально",
    permissions: { closeWithoutCompletion: false },
  });
  const entries = (await history()).filter(
    (entry) => entry.id > lastId && ["status", "outcome", "cancelReason"].includes(entry.field),
  );
  expect(entries.map((entry) => entry.field).sort()).toEqual(["cancelReason", "outcome", "status"]);
  expect(entries.every((entry) => entry.actor?.id === personId && Number.isFinite(Date.parse(entry.at)))).toBe(true);
  expect(entries.find((entry) => entry.field === "cancelReason")?.to?.text).toBe("Неактуально");
  expect(entries.find((entry) => entry.field === "status")?.to?.text).toBe("Решено");
  expect(
    (await write(author, "POST", path + "/cancel", { version: closed.json<Ticket>().version, reason: "Дубликат" }))
      .statusCode,
  ).toBe(409);
  const reopened = await write(author, "POST", path + "/transition", {
    version: closed.json<Ticket>().version,
    statusId: ticket.statusId,
  });
  expect(reopened.statusCode, reopened.body).toBe(200);
  expect(reopened.json<Ticket>()).toMatchObject({ outcome: null, cancelReason: null });
  await role("profile-member");
  expect(
    (await write(author, "POST", path + "/cancel", { version: reopened.json<Ticket>().version, reason: "Дубликат" }))
      .statusCode,
  ).toBe(403);
});

async function comment(client = author) {
  const response = await write(client, "POST", `/api/v1/tickets/${ticket.key}/comments`, { body: "Original comment" });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<TicketComment>();
}
async function upload(client = author) {
  const started = await write(client, "POST", `/api/v1/tickets/${ticket.key}/uploads`, {
    name: "evidence.png",
    size: PNG.length,
  });
  expect(started.statusCode, started.body).toBe(201);
  const completed = await write(client, "PUT", `/api/v1/uploads/${started.json<UploadSession>().id}?offset=0`, PNG, {
    "content-type": "application/octet-stream",
  });
  expect(completed.statusCode, completed.body).toBe(200);
  return completed.json<UploadSession>().attachment!;
}
async function comments(client = author) {
  const response = await client.request("GET", `/api/v1/tickets/${ticket.key}/comments`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ items: TicketComment[] }>().items;
}
async function attachments(client = author) {
  const response = await client.request("GET", `/api/v1/tickets/${ticket.key}/attachments`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ items: Attachment[] }>().items;
}

test("Reader revocation removes authors' comment and attachment controls and enforces read-only CRUD", async () => {
  const mine = await comment();
  const file = await upload();
  expect(mine).toMatchObject({ canEdit: true, canDelete: true });
  expect(file.canDelete).toBe(true);
  await role("profile-reader");
  expect((await comments())[0]).toMatchObject({ id: mine.id, canEdit: false, canDelete: false });
  expect((await attachments())[0]).toMatchObject({ id: file.id, canDelete: false });
  for (const [method, url, body] of [
    ["PATCH", `/api/v1/comments/${mine.id}`, { body: "Rejected edit" }],
    ["DELETE", `/api/v1/comments/${mine.id}`, undefined],
    ["DELETE", file.url, undefined],
    ["POST", `/api/v1/tickets/${ticket.key}/comments`, { body: "Rejected create" }],
    ["POST", `/api/v1/tickets/${ticket.key}/uploads`, { name: "rejected.png", size: PNG.length }],
  ] as const) {
    const denied = await write(author, method, url, body);
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().code).toBe("forbidden");
  }
  expect((await comments())[0]).toMatchObject({ body: "Original comment", deleted: false });
  expect((await author.request("GET", file.url)).rawPayload).toEqual(PNG);
  // Moderation remains available after the author's rights are removed.
  expect((await comments(admin))[0]).toMatchObject({ canEdit: false, canDelete: true });
  expect((await attachments(admin))[0]?.canDelete).toBe(true);
  expect((await write(admin, "DELETE", `/api/v1/comments/${mine.id}`)).statusCode).toBe(200);
  expect((await write(admin, "DELETE", file.url)).statusCode).toBe(204);
});

test("Observer retains own-comment CRUD but loses own-file removal; only the author or moderators can remove files", async () => {
  const mine = await comment();
  const file = await upload();
  const foreign = await upload(admin);
  await role("profile-observer");
  expect((await comments())[0]).toMatchObject({ canEdit: true, canDelete: true });
  expect((await attachments()).find((item) => item.id === file.id)?.canDelete).toBe(false);
  expect((await write(author, "PATCH", `/api/v1/comments/${mine.id}`, { body: "Observer edit" })).statusCode).toBe(200);
  const added = await comment();
  expect((await write(author, "DELETE", `/api/v1/comments/${added.id}`)).statusCode).toBe(200);
  expect((await write(author, "DELETE", file.url)).statusCode).toBe(403);
  expect(
    (await write(author, "POST", `/api/v1/tickets/${ticket.key}/uploads`, { name: "observer.png", size: PNG.length }))
      .statusCode,
  ).toBe(403);
  await role("profile-member");
  expect((await attachments()).find((item) => item.id === file.id)?.canDelete).toBe(true);
  expect((await write(author, "DELETE", file.url)).statusCode).toBe(204);
  expect((await attachments()).find((item) => item.id === foreign.id)?.canDelete).toBe(false);
  expect((await write(author, "DELETE", foreign.url)).statusCode).toBe(403);
  await role("profile-team-pm");
  expect((await write(author, "DELETE", foreign.url)).statusCode).toBe(403);
  await role("profile-guild-lead");
  expect((await attachments()).find((item) => item.id === foreign.id)?.canDelete).toBe(true);
  expect((await write(author, "DELETE", foreign.url)).statusCode).toBe(204);
});

test("past authorship does not expose content after ticket access is revoked", async () => {
  const mine = await comment();
  const file = await upload();
  expect((await write(admin, "DELETE", `/api/v1/access/grants/${grantId}`)).statusCode).toBe(204);
  for (const [method, url, body] of [
    ["GET", `/api/v1/tickets/${ticket.key}/comments`, undefined],
    ["GET", `/api/v1/tickets/${ticket.key}/attachments`, undefined],
    ["GET", file.url, undefined],
    ["PATCH", `/api/v1/comments/${mine.id}`, { body: "No access" }],
    ["DELETE", `/api/v1/comments/${mine.id}`, undefined],
    ["DELETE", file.url, undefined],
  ] as const) {
    const denied = await write(author, method, url, body);
    expect(denied.statusCode, denied.body).toBe(404);
    expect(denied.json().code).toBe("not_found");
  }
  expect((await comments(admin))[0]).toMatchObject({ body: "Original comment", deleted: false });
  expect((await attachments(admin))[0]?.id).toBe(file.id);
});

test("only administrators can archive and restore, including after a role change", async () => {
  const path = "/api/v1/tickets/" + ticket.key;
  const asMember = (await author.request("GET", path)).json<Ticket>();
  expect(asMember.permissions).toMatchObject({ status: true, archive: false, trash: false });
  expect(
    (await write(author, "POST", path + "/archive", { version: ticket.version, reason: "postponed" })).statusCode,
  ).toBe(403);
  await role("profile-space-admin");
  const archived = await write(author, "POST", path + "/archive", { version: ticket.version, reason: "postponed" });
  expect(archived.statusCode).toBe(200);
  expect(archived.json<Ticket>().permissions).toMatchObject({ status: false, archive: true });
  const version = archived.json<Ticket>().version;
  await role("profile-observer");
  expect((await write(author, "POST", path + "/unarchive", { version })).statusCode).toBe(403);
  await role("profile-member");
  expect((await write(author, "POST", path + "/cancel", { version, reason: "wrong state" })).statusCode).toBe(409);
  expect((await write(author, "POST", path + "/unarchive", { version })).statusCode).toBe(403);
  await role("profile-space-admin");
  const restored = await write(author, "POST", path + "/unarchive", { version });
  expect(restored.statusCode).toBe(200);
  expect(restored.json<Ticket>()).toMatchObject({
    archived: null,
    statusId: ticket.statusId,
    permissions: { status: true, archive: true },
  });
});
