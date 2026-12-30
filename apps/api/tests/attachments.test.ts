import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  Attachment,
  AttachmentSettings,
  HistoryEntry,
  Ticket,
  TicketType,
  UploadSession,
} from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { attachmentService } from "../src/attachments/routes.js";
import type { UserRow } from "../src/auth/sessions.js";
import { testConfig } from "../src/config.js";

/** YT-13: вложения через API. */
let app: FastifyInstance;
let admin: Client;
let config: ReturnType<typeof testConfig>;
afterEach(async () => app?.close());
beforeEach(async () => {
  config = testConfig();
  app = await createTestApp(config);
  admin = (await signIn(app, { login: "admin" })).user;
});

type Body<T> = T & { code?: string; refusal?: { reason: string }; offset?: number };
async function send<T>(
  user: Client,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await user.request(method, url, body, { ...(await csrf(user)), ...headers });
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as Body<T> };
}
const get = async <T>(user: Client, url: string) => (await user.request("GET", url)).json() as T;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
/** «Видео» MP4: сигнатура ftyp и заданный размер. */
const mp4 = (size: number) => {
  const data = Buffer.alloc(size, 1);
  data.write("ftypisom", 4, "latin1");
  return data;
};

async function ticket(space = "space-production", title = "Камера дёргается") {
  const types = (await get<{ items: TicketType[] }>(admin, "/api/v1/ticket-types")).items;
  const typeId = (types.find((item) => item.key === "bug") as TicketType).id;
  return (await send<Ticket>(admin, "POST", "/api/v1/tickets", { spaceId: space, typeId, title })).body;
}

const chunk = (user: Client, id: string, offset: number, data: Buffer) =>
  send<UploadSession>(user, "PUT", `/api/v1/uploads/${id}?offset=${offset}`, data, {
    "content-type": "application/octet-stream",
  });

async function upload(user: Client, key: string, name: string, data: Buffer) {
  const started = await send<UploadSession>(user, "POST", `/api/v1/tickets/${key}/uploads`, {
    name,
    size: data.length,
  });
  if (started.status !== 201) return started;
  let offset = 0;
  let last = started;
  while (offset < data.length) {
    last = await chunk(user, started.body.id, offset, data.subarray(offset, offset + started.body.chunkSize));
    if (last.status !== 200) return last;
    offset = last.body.offset;
  }
  return last;
}

describe("attachments (R-2.24)", () => {
  test("a replacement keeps the public URL and rejects an out-of-date competing upload without losing either stored version", async () => {
    const bug = await ticket();
    const first = (await upload(admin, bug.key, "original.png", PNG)).body.attachment!;
    const changed = Buffer.concat([PNG, Buffer.from("changed")]);
    const start = () =>
      send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
        name: "new.png",
        size: changed.length,
        replacesId: first.id,
        previousRevision: 1,
      });
    const a = await start(),
      b = await start();
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const published = await chunk(admin, a.body.id, 0, changed);
    expect(published.status).toBe(200);
    expect(published.body.attachment).toMatchObject({ name: "new.png", id: first.id, url: first.url, revision: 2 });
    expect((await chunk(admin, b.body.id, 0, changed)).status).toBe(409);
    expect((await start()).status).toBe(409);
    const list = await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ revision: 2, name: "new.png" });
    const versions = await get<{ items: Attachment[] }>(admin, first.url + "/versions");
    expect(versions.items.map((a) => a.revision)).toEqual([2, 1]);
    expect((await admin.request("GET", first.url)).rawPayload).toEqual(changed);
    expect((await admin.request("GET", versions.items[1]!.url)).rawPayload).toEqual(PNG);
    expect((await admin.request("GET", first.url + "?version=3")).statusCode).toBe(404);
    const other = await ticket();
    expect(
      (
        await send(admin, "POST", `/api/v1/tickets/${other.key}/uploads`, {
          name: "other.png",
          size: PNG.length,
          replacesId: first.id,
          previousRevision: 2,
        })
      ).status,
    ).toBe(404);
    expect((await send(admin, "DELETE", first.url)).status).toBe(204);
    expect((await admin.request("GET", first.url + "?version=1")).statusCode).toBe(404);
    expect(await app.db.prepare("SELECT id FROM attachments WHERE version_of=?").get(first.id)).toBeFalsy();
  });

  test("cleanup rechecks expiry at deletion and preserves a concurrent resume and its bytes", async () => {
    const bug = await ticket();
    const start = async (name: string) => {
      const response = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
        name,
        size: PNG.length,
      });
      expect(response.status).toBe(201);
      return response.body.id;
    };
    const resumed = await start("resumed.png");
    const expired = await start("expired.png");
    const part = (id: string) => join(config.attachmentsPath, "uploads", `${id}.part`);
    const prepare = app.db.prepare.bind(app.db);
    await prepare("UPDATE attachment_uploads SET updated_at=1 WHERE id IN (?,?)").run(resumed, expired);
    let updated = false;
    const resume = async () => {
      updated = true;
      const result = await chunk(admin, resumed, 0, PNG.subarray(0, 40));
      expect(result.status).toBe(200);
    };
    // Let another writer commit just before cleanup's deletion, after the old
    // implementation would already have selected its list of stale IDs.
    const pause = vi.spyOn(app.db, "prepare").mockImplementation((sql: string) => {
      const stmt = prepare(sql);
      if (updated || !sql.startsWith("DELETE FROM attachment_uploads")) return stmt;
      const all = stmt.all.bind(stmt);
      const run = stmt.run.bind(stmt);
      return Object.assign(stmt, {
        all: async (...args: unknown[]) => {
          await resume();
          return all(...args);
        },
        run: async (...args: unknown[]) => {
          await resume();
          return run(...args);
        },
      });
    });
    try {
      await start("next.png");
    } finally {
      pause.mockRestore();
    }
    expect(updated).toBe(true);
    expect(await readFile(part(resumed))).toEqual(PNG.subarray(0, 40));
    await expect(readFile(part(expired))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await prepare("SELECT id FROM attachment_uploads WHERE id=?").get(expired)).toBeUndefined();
    expect((await chunk(admin, resumed, 40, PNG.subarray(40))).body.attachment).toMatchObject({ name: "resumed.png" });
  });

  test("a screenshot is attached, listed, shown inline with safe headers and recorded in the history; deleting too", async () => {
    const bug = await ticket();
    const done = await upload(admin, bug.key, "../../скриншот <камера>.png", PNG);
    expect(done.status).toBe(200);
    const attachment = done.body.attachment as Attachment;
    expect(attachment).toMatchObject({ name: "скриншот камера.png", kind: "png", group: "image", size: PNG.length });

    const file = await admin.request("GET", attachment.url);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.headers["content-security-policy"]).toContain("sandbox");
    expect(file.headers["content-disposition"]).toMatch(/^inline;/);
    expect(file.rawPayload.equals(PNG)).toBe(true);

    expect((await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`)).items).toHaveLength(1);
    expect((await send(admin, "DELETE", attachment.url)).status).toBe(204);
    expect((await admin.request("GET", attachment.url)).statusCode).toBe(404);
    const history = (await get<{ items: HistoryEntry[] }>(admin, `/api/v1/tickets/${bug.key}/history`)).items.filter(
      (entry) => entry.field === "attachments",
    );
    expect(history.map((entry) => [entry.from?.text ?? null, entry.to?.text ?? null])).toEqual([
      ["скриншот камера.png", null],
      [null, "скриншот камера.png"],
    ]);
  });

  test("a big video uploads in chunks and continues from the break after a lost connection; it plays with Range", async () => {
    const bug = await ticket();
    const video = mp4(9 * 1024 * 1024 + 123);
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "запись бага.mp4",
      size: video.length,
    });
    const { id, chunkSize } = started.body;
    expect((await chunk(admin, id, 0, video.subarray(0, chunkSize))).body.offset).toBe(chunkSize);
    // Обрыв: клиент не знает, дошла ли вторая часть, и спрашивает сервер.
    expect((await get<UploadSession>(admin, `/api/v1/uploads/${id}`)).offset).toBe(chunkSize);
    // Повтор с неверного места — 409 и место, откуда продолжать.
    const wrong = await chunk(admin, id, 0, video.subarray(0, chunkSize));
    expect(wrong.status).toBe(409);
    expect(wrong.body.offset).toBe(chunkSize);
    let offset = chunkSize;
    let last = wrong;
    while (offset < video.length) {
      last = await chunk(admin, id, offset, video.subarray(offset, offset + chunkSize));
      offset = last.body.offset;
    }
    const attachment = last.body.attachment as Attachment;
    expect(attachment).toMatchObject({ kind: "mp4", group: "video", size: video.length });
    const part = await admin.request("GET", attachment.url, undefined, { range: "bytes=4-11" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 4-11/${video.length}`);
    expect(part.body).toBe("ftypisom");
  });

  test("simultaneous chunks at the same offset write and publish the declared bytes only once", async () => {
    const bug = await ticket();
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "race.png",
      size: PNG.length,
    });
    const attempts = await Promise.all([chunk(admin, started.body.id, 0, PNG), chunk(admin, started.body.id, 0, PNG)]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
    const completed = attempts.find(({ status }) => status === 200)!;
    const attachment = completed.body.attachment as Attachment;
    expect(attachment.size).toBe(PNG.length);
    const file = await admin.request("GET", attachment.url);
    expect(Number(file.headers["content-length"])).toBe(PNG.length);
    expect(file.rawPayload).toEqual(PNG);
    expect((await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`)).items).toHaveLength(1);
  });

  test("completed chunk retries conflict only for their owner and preserve published bytes", async () => {
    const bug = await ticket();
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "retry.png",
      size: PNG.length,
    });
    const completed = await chunk(admin, started.body.id, 0, PNG);
    expect(completed.status).toBe(200);
    const retry = await chunk(admin, started.body.id, 0, PNG);
    expect(retry.status).toBe(409);
    expect(retry.body.offset).toBe(PNG.length);
    const anna = (await signIn(app, { login: "anna" })).user;
    const unrelated = await chunk(anna, started.body.id, 0, PNG);
    expect(unrelated.status).toBe(404);
    expect(unrelated.body.offset).toBeUndefined();
    expect((await admin.request("GET", completed.body.attachment!.url)).rawPayload).toEqual(PNG);
    expect((await send(admin, "DELETE", `/api/v1/uploads/${started.body.id}`)).status).toBe(404);
  });

  test("chunks after cancellation remain unknown uploads", async () => {
    const bug = await ticket();
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "cancelled.png",
      size: PNG.length,
    });
    expect((await send(admin, "DELETE", `/api/v1/uploads/${started.body.id}`)).status).toBe(204);
    const retry = await chunk(admin, started.body.id, 0, PNG);
    expect(retry.status).toBe(404);
    expect(retry.body.offset).toBeUndefined();
    expect((await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`)).items).toEqual([]);
  });

  test("cancellation while the completed file is being finalized prevents publication", async () => {
    const bug = await ticket();
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "cancel.png",
      size: PNG.length,
    });
    const viewer = (await app.db
      .prepare(
        'SELECT *, is_test AS "isTest" FROM users WHERE id = (SELECT user_id FROM attachment_uploads WHERE id = ?)',
      )
      .get(started.body.id)) as UserRow;
    const service = attachmentService(app.db, config.attachmentsPath, config.ticketKeyPrefix);
    const pending = service.chunk(viewer, started.body.id, 0, PNG);
    const rejected = expect(pending).rejects.toMatchObject({ status: 404, code: "not_found" });
    await service.cancel(viewer, started.body.id);
    await rejected;
    expect(await service.list(viewer, bug.key)).toEqual([]);
    expect(await app.db.prepare("SELECT id FROM attachment_uploads WHERE id = ?").get(started.body.id)).toBeUndefined();
  });

  test("a database error during publication restores the complete upload part", async () => {
    const bug = await ticket();
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "rollback.png",
      size: PNG.length,
    });
    const prepare = app.db.prepare.bind(app.db);
    const fault = vi.spyOn(app.db, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("INSERT INTO attachments (")) throw new Error("publication failed");
      return prepare(sql);
    });
    try {
      const result = await chunk(admin, started.body.id, 0, PNG);
      expect(result.status).toBe(500);
    } finally {
      fault.mockRestore();
    }
    expect(await readFile(join(config.attachmentsPath, "uploads", `${started.body.id}.part`))).toEqual(PNG);
    expect(await app.db.prepare("SELECT received FROM attachment_uploads WHERE id = ?").get(started.body.id)).toEqual({
      received: PNG.length,
    });
    expect((await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`)).items).toEqual([]);
  });

  test("too big or a forbidden type is refused before the upload starts, with a clear reason, not 413", async () => {
    const bug = await ticket();
    const settings = await get<AttachmentSettings>(admin, "/api/v1/attachment-settings");
    const big = await send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, {
      name: "огромное.mp4",
      size: settings.maxFileBytes + 1,
    });
    expect(big.status).toBe(422);
    expect(big.body).toMatchObject({
      code: "upload_refused",
      refusal: { reason: "file_size", limit: settings.maxFileBytes },
    });
    const exe = await send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, { name: "setup.exe", size: 10 });
    expect(exe.body.refusal).toMatchObject({ reason: "type" });
    const svg = await send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, { name: "logo.svg", size: 10 });
    expect(svg.body.refusal).toMatchObject({ reason: "type" });
  });

  test("UTF-8 Markdown survives sample and stream boundaries and a resumed upload without changing bytes", async () => {
    const bug = await ticket();
    const prefix = Buffer.from("# " + "x".repeat(4093) + "Я");
    const middle = Buffer.from("y".repeat(65535 - prefix.length) + "🧭");
    const suffix = Buffer.from("\n## Вторая версия\n");
    const original = Buffer.concat([
      prefix,
      middle,
      Buffer.alloc(144323 - prefix.length - middle.length - suffix.length, 32),
      suffix,
    ]);
    const start = await send<UploadSession>(admin, "POST", "/api/v1/tickets/" + bug.key + "/uploads", {
      name: "маршрут.md",
      size: original.length,
    });
    expect(start.status).toBe(201);
    const first = await chunk(admin, start.body.id, 0, original.subarray(0, 4096));
    expect(first.status).toBe(200);
    const end = await chunk(admin, start.body.id, first.body.offset, original.subarray(4096));
    expect(end.status).toBe(200);
    expect((await admin.request("GET", end.body.attachment!.url)).rawPayload).toEqual(original);
    for (const tail of [Buffer.of(0xd0), Buffer.of(0), Buffer.from("<scr" + "ipt>")]) {
      const invalid = await upload(admin, bug.key, "bad.md", Buffer.concat([Buffer.alloc(65534, 32), tail]));
      expect(invalid.status).toBe(422);
      expect(invalid.body.code).toBe("file_type_mismatch");
    }
    expect(
      (await get<{ items: Attachment[] }>(admin, "/api/v1/tickets/" + bug.key + "/attachments")).items,
    ).toHaveLength(1);
  });

  test("a file with a forged extension is refused at the first chunk", async () => {
    const bug = await ticket();
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    const forged = await upload(admin, bug.key, "картинка.png", html);
    expect(forged.status).toBe(422);
    expect(forged.body.code).toBe("file_type_mismatch");
    const text = await upload(admin, bug.key, "лог.txt", Buffer.from("<script>alert(1)</script>"));
    expect(text.body.code).toBe("file_type_mismatch");
    expect((await get<{ items: Attachment[] }>(admin, `/api/v1/tickets/${bug.key}/attachments`)).items).toEqual([]);
  });

  test("a direct link to a file without rights on the ticket is refused", async () => {
    const secret = await ticket("space-direction", "Договор");
    const done = await upload(admin, secret.key, "договор.pdf", Buffer.from("%PDF-1.7\n..."));
    const url = (done.body.attachment as Attachment).url;
    const anna = (await signIn(app, { login: "anna" })).user;
    expect((await anna.request("GET", url)).statusCode).toBe(404);
    expect((await anna.request("GET", `/api/v1/tickets/${secret.key}/attachments`)).statusCode).toBe(404);
    const anonymous = await app.inject({ method: "GET", url });
    expect(anonymous.statusCode).toBe(401);
    // Нельзя продолжить чужую загрузку.
    const started = await send<UploadSession>(admin, "POST", `/api/v1/tickets/${secret.key}/uploads`, {
      name: "a.png",
      size: PNG.length,
    });
    expect((await chunk(anna, started.body.id, 0, PNG)).status).toBe(404);
  });

  test("an admin changes the limit without a restart; members cannot", async () => {
    const bug = await ticket();
    const current = await get<AttachmentSettings>(admin, "/api/v1/attachment-settings");
    const changed = await send<AttachmentSettings>(admin, "PUT", "/api/v1/attachment-settings", {
      maxFileBytes: 1024,
      maxTicketBytes: current.maxTicketBytes,
      maxSpaceBytes: current.maxSpaceBytes,
      allowed: ["png"],
    });
    expect(changed.body).toMatchObject({ maxFileBytes: 1024, allowed: ["png"] });
    const bigPng = Buffer.concat([PNG, Buffer.alloc(2000)]);
    expect((await upload(admin, bug.key, "a.png", bigPng)).body.refusal).toMatchObject({
      reason: "file_size",
      limit: 1024,
    });
    expect((await upload(admin, bug.key, "a.png", PNG)).status).toBe(200);
    expect((await upload(admin, bug.key, "a.pdf", Buffer.from("%PDF-1"))).body.refusal).toMatchObject({
      reason: "type",
    });
    const anna = (await signIn(app, { login: "anna" })).user;
    expect((await send(anna, "PUT", "/api/v1/attachment-settings", { ...current, allowed: ["png"] })).status).toBe(403);
  });

  test("parallel upload starts cannot reserve the same remaining quota", async () => {
    const bug = await ticket();
    const settings = await get<AttachmentSettings>(admin, "/api/v1/attachment-settings");
    await send(admin, "PUT", "/api/v1/attachment-settings", {
      maxFileBytes: 1024,
      maxTicketBytes: 1100,
      maxSpaceBytes: settings.maxSpaceBytes,
      allowed: settings.allowed,
    });
    const results = await Promise.all(
      ["a.png", "b.png"].map((name) => send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, { name, size: 700 })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(results.find((r) => r.status === 422)?.body.refusal?.reason).toBe("ticket_size");
  });

  test("the ticket limit counts files and pending uploads", async () => {
    const bug = await ticket();
    const current = await get<AttachmentSettings>(admin, "/api/v1/attachment-settings");
    await send(admin, "PUT", "/api/v1/attachment-settings", {
      maxFileBytes: 1024,
      maxTicketBytes: 1100,
      maxSpaceBytes: current.maxSpaceBytes,
      allowed: current.allowed,
    });
    expect((await upload(admin, bug.key, "a.png", PNG)).status).toBe(200);
    const pending = await send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, { name: "b.png", size: 700 });
    expect(pending.status).toBe(201);
    // Незавершённая загрузка тоже занимает место: третья не помещается.
    const third = await send(admin, "POST", `/api/v1/tickets/${bug.key}/uploads`, { name: "c.png", size: 300 });
    expect(third.body.refusal).toMatchObject({ reason: "ticket_size", limit: 1100 });
  });

  test("someone who only sees the ticket cannot delete another person's attachment", async () => {
    const bug = await ticket();
    const done = await upload(admin, bug.key, "a.png", PNG);
    const anna = (await signIn(app, { login: "anna" })).user;
    const listed = (await get<{ items: Attachment[] }>(anna, `/api/v1/tickets/${bug.key}/attachments`)).items;
    expect(listed[0]?.canDelete).toBe(false);
    expect((await send(anna, "DELETE", (done.body.attachment as Attachment).url)).status).toBe(403);
  });
});

test("configurable document fields use a real file or URL binding and leave former text unchanged", async () => {
  const bug = await ticket();
  const field = (
    await send<{ id: string; key: string }>(admin, "POST", "/api/v1/fields", { name: "Reference plan", kind: "text" })
  ).body;
  const type = (await get<{ items: TicketType[] }>(admin, "/api/v1/ticket-types")).items.find(
    (type) => type.id === bug.typeId,
  )!;
  const set = await send<TicketType>(admin, "PATCH", "/api/v1/ticket-types/" + bug.typeId, {
    fieldIds: [...type.fieldIds, field.id],
    documentFieldIds: [field.id],
  });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  expect(set.body.documentFieldIds).toEqual([field.id]);
  const path = "/api/v1/tickets/" + bug.key;
  const current = () => get<Ticket>(admin, path);
  expect((await current()).documentBindings).toEqual({ [field.key]: false });
  expect(
    (await send(admin, "POST", path + "/uploads", { name: "t.png", size: PNG.length, purpose: "unconfigured" })).status,
  ).toBe(400);
  const loose = await send(admin, "PATCH", path, {
    version: bug.version,
    values: { [field.key]: "https://manual.example.invalid/doc" },
  });
  expect(loose.status).toBe(400);
  expect((await current()).documentBindings).toEqual({ [field.key]: false });
  const started = await send<UploadSession>(admin, "POST", path + "/uploads", {
    name: "t.png",
    size: PNG.length,
    purpose: field.key,
  });
  expect(started.status).toBe(201);
  const file = (await chunk(admin, started.body.id, 0, PNG)).body.attachment!;
  expect(file.purpose).toBe(field.key);
  expect((await current()).documentBindings).toEqual({ [field.key]: true });
  expect((await current()).values[field.key]).toBeUndefined();
  expect((await send(admin, "DELETE", file.url)).status).toBe(204);
  expect((await current()).documentBindings).toEqual({ [field.key]: false });
  const link = await send<{ items: { id: string; purpose: string }[] }>(admin, "POST", path + "/web-links", {
    url: "https://manual.example.invalid/doc",
    title: "Plan",
    purpose: field.key,
  });
  expect(link.status, JSON.stringify(link.body)).toBe(200);
  expect(link.body.items[0]?.purpose).toBe(field.key);
  expect((await current()).documentBindings).toEqual({ [field.key]: true });
  expect((await send(admin, "DELETE", "/api/v1/web-links/" + link.body.items[0]!.id)).status).toBe(200);
  expect((await current()).documentBindings).toEqual({ [field.key]: false });
});
