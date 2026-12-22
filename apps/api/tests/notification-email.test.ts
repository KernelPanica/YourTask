import { afterEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createSendmailTransport } from "../src/notifications/email-transport.js";
import { randomUUID } from "node:crypto";
import { createTestApp, signIn, csrf } from "./helpers.js";
import { createEmailWorker, nextMorning, type EmailMessage } from "../src/notifications/email.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

// Delivery is injected: these tests never invoke a mail server or sendmail.
describe("notification email", () => {
  test("morning scheduling uses the recipient timezone and crosses DST", () => {
    expect(nextMorning(Date.parse("2026-03-28T12:00:00Z"), "Europe/Berlin", 9)).toBe(
      Date.parse("2026-03-29T07:00:00Z"),
    );
    expect(nextMorning(Date.parse("2026-11-29T05:00:00Z"), "Europe/Moscow", 9)).toBe(
      Date.parse("2026-11-29T06:00:00Z"),
    );
  });

  async function fixture(extra: { mode?: string; timezone?: string; morningHour?: number } = {}) {
    app = await createTestApp();
    const admin = (await signIn(app, { login: "admin" })).user;
    const user = (await app.db.prepare("SELECT id FROM users WHERE role = 'superadmin' LIMIT 1").get()) as {
      id: string;
    };
    const type = (await app.db.prepare("SELECT id FROM ticket_types WHERE key = 'task' LIMIT 1").get()) as {
      id: string;
    };
    const space = (await app.db.prepare("SELECT id FROM spaces WHERE slug = 'production' LIMIT 1").get()) as {
      id: string;
    };
    const created = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Private title", typeId: type.id, spaceId: space.id },
      await csrf(admin),
    );
    expect(created.statusCode).toBe(201);
    const ticket = created.json() as { id: string; key: string };
    await app.db.prepare("UPDATE users SET email = 'recipient@example.test' WHERE id = ?").run(user.id);
    await app.db
      .prepare("INSERT INTO notification_email_settings(user_id,enabled,mode,timezone,morning_hour) VALUES (?,1,?,?,?)")
      .run(user.id, extra.mode ?? "batched", extra.timezone ?? "UTC", extra.morningHour ?? 9);
    const queue = async (createdAt: number, kind = "assigned", payload: Record<string, unknown> = {}) => {
      const id = randomUUID();
      await app.db
        .prepare("INSERT INTO event_queue(id,channel,user_id,kind,payload,created_at) VALUES (?,'email',?,?,?,?)")
        .run(id, user.id, kind, JSON.stringify({ entries: [{ ticketId: ticket.id }], ...payload }), createdAt);
      return id;
    };
    const sent: EmailMessage[] = [];
    let now = Date.parse("2026-11-29T12:00:00Z");
    let fail = false;
    const worker = createEmailWorker(app.db, {
      transport: {
        send: async (message) => {
          if (fail) throw new Error("secret credentials");
          sent.push(message);
        },
      },
      from: "notifications@example.test",
      publicUrl: "https://task.example.test",
      clock: () => now,
    });
    return {
      user,
      ticket,
      queue,
      worker,
      sent,
      now,
      time: (value: number) => {
        now = value;
      },
      fail: () => {
        fail = true;
      },
      recover: () => {
        fail = false;
      },
    };
  }

  test("waits fifteen minutes then combines due events into one message per recipient", async () => {
    const f = await fixture();
    await f.queue(f.now);
    await f.queue(f.now + 60_000, "commented");
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    f.time(f.now + 15 * 60_000);
    await Promise.all([f.worker.run(), f.worker.run()]);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toContain(f.ticket.key);
    expect(f.sent[0]?.text).toContain("https://task.example.test/tickets/");
    await f.worker.run();
    expect(f.sent).toHaveLength(1);
  });

  test("rechecks opt-in, active status, event preferences, and ticket access", async () => {
    const f = await fixture();
    const expired = f.now - 16 * 60_000;
    await f.queue(expired);
    await app.db.prepare("UPDATE notification_email_settings SET enabled = 0").run();
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    await app.db.prepare("UPDATE notification_email_settings SET enabled = 1").run();
    await f.queue(expired);
    await app.db.prepare("UPDATE users SET deactivated_at = ? WHERE id = ?").run(f.now, f.user.id);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    await app.db.prepare("UPDATE users SET deactivated_at = NULL WHERE id = ?").run(f.user.id);
    await f.queue(expired);
    await app.db.prepare("INSERT INTO notification_prefs(user_id,kind,enabled) VALUES (?,'assigned',0)").run(f.user.id);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    await app.db.prepare("DELETE FROM notification_prefs").run();
    await f.queue(expired);
    await app.db.prepare("UPDATE tickets SET purged_at = ? WHERE id = ?").run(f.now, f.ticket.id);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    expect(
      await app.db
        .prepare("SELECT count(*) AS n FROM event_queue WHERE channel='email' AND delivered_at IS NULL")
        .get(),
    ).toEqual({ n: 0 });
  });

  test("rights revoked while queued prevent disclosure", async () => {
    const f = await fixture();
    await f.queue(f.now - 16 * 60_000);
    await app.db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(f.user.id);
    await app.db.prepare("DELETE FROM access_grants").run();
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
  });

  test("morning digest waits until the next recipient-local morning", async () => {
    const f = await fixture({ mode: "morning", timezone: "Europe/Moscow" });
    const eventTime = Date.parse("2026-11-29T05:00:00Z");
    await f.queue(eventTime);
    f.time(eventTime);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    f.time(Date.parse("2026-11-29T06:00:00Z"));
    await f.worker.run();
    expect(f.sent).toHaveLength(1);
  });

  test("retries with backoff without storing transport diagnostics", async () => {
    const f = await fixture();
    const id = await f.queue(f.now - 16 * 60_000);
    f.fail();
    await f.worker.run();
    expect(await app.db.prepare("SELECT attempts,last_error FROM event_queue WHERE id=?").get(id)).toEqual({
      attempts: 1,
      last_error: "Email delivery failed",
    });
    f.recover();
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    f.time(f.now + 60_000);
    await f.worker.run();
    expect(f.sent).toHaveLength(1);
  });

  test("missing opted-in settings never send historical queue entries", async () => {
    const f = await fixture();
    await f.queue(f.now - 16 * 60_000);
    await app.db.prepare("DELETE FROM notification_email_settings").run();
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
  });
  test("future morning rows cannot starve scheduled ready email", async () => {
    const f = await fixture({ mode: "morning" });
    await app.db.transaction(async () => {
      for (let index = 0; index < 1001; index++) await f.queue(f.now);
    })();
    const ready = await f.queue(f.now - 24 * 3_600_000);
    await app.db.prepare("UPDATE event_queue SET next_attempt_at = ? WHERE id = ?").run(f.now, ready);
    await f.worker.run();
    expect(f.sent).toHaveLength(1);
    expect(await app.db.prepare("SELECT delivered_at FROM event_queue WHERE id = ?").get(ready)).toEqual({
      delivered_at: f.now,
    });
  });

  test("unsubscribed and edited saved selections are dropped before delivery", async () => {
    const f = await fixture();
    const filterId = randomUUID();
    const subscriptionId = randomUUID();
    await app.db
      .prepare(
        "INSERT INTO saved_filters(id,name,query,owner_id,created_at,updated_at) VALUES (?,'Selection','status = Backlog',?,?,?)",
      )
      .run(filterId, f.user.id, f.now, f.now);
    await app.db
      .prepare(
        "INSERT INTO filter_subscriptions(id,filter_id,user_id,query_snapshot,created_at,updated_at) VALUES (?,?,?,'status = Backlog',?,?)",
      )
      .run(subscriptionId, filterId, f.user.id, f.now, f.now);
    await f.queue(f.now - 16 * 60_000, "filter_matched", {
      entries: [{ ticketId: f.ticket.id, filterSubscriptionId: subscriptionId }],
    });
    await app.db.prepare("UPDATE saved_filters SET query = 'status = Creation' WHERE id=?").run(filterId);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    await f.queue(f.now - 16 * 60_000, "filter_matched", {
      entries: [{ ticketId: f.ticket.id, filterSubscriptionId: subscriptionId }],
    });
    await app.db.prepare("DELETE FROM filter_subscriptions WHERE id=?").run(subscriptionId);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
  });

  test("rejects unsafe mail headers before invoking a process", async () => {
    expect(() => createSendmailTransport("relative-path")).toThrow("absolute");
    const transport = createSendmailTransport("/nonexistent/sendmail");
    await expect(
      transport.send({
        from: "from@example.test",
        to: "victim@example.test\r\nBcc:spy@example.test",
        subject: "Notification",
        text: "Private text",
        messageId: "<abc@example.test>",
      }),
    ).rejects.toThrow("headers");
  });
  test("leases prevent competing sends and close waits for active delivery", async () => {
    const f = await fixture();
    await f.queue(f.now - 16 * 60_000);
    let release!: () => void;
    let entered!: () => void;
    const entering = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const sending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const owner = createEmailWorker(app.db, {
      transport: {
        send: async () => {
          entered();
          await sending;
        },
      },
      from: "notifications@example.test",
      publicUrl: "http://[::1]:5173",
      clock: () => f.now,
    });
    const delivery = owner.run();
    await entering;
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    let closed = false;
    const closing = owner.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    release();
    await Promise.all([delivery, closing]);
    expect(closed).toBe(true);
    await owner.run();
    expect(
      await app.db
        .prepare("SELECT count(*) AS n FROM event_queue WHERE channel='email' AND delivered_at IS NULL")
        .get(),
    ).toEqual({ n: 0 });
  });

  test("a replacement reclaims expired delivery and the previous owner cannot schedule a retry", async () => {
    const f = await fixture();
    const id = await f.queue(f.now - 16 * 60_000);
    let started!: (message: EmailMessage) => void;
    let failDelivery!: (error: Error) => void;
    const pending = new Promise<EmailMessage>((resolve) => {
      started = resolve;
    });
    const abandoned = createEmailWorker(app.db, {
      transport: {
        send: (message) =>
          new Promise((_resolve, reject) => {
            failDelivery = reject;
            started(message);
          }),
      },
      from: "notifications@example.test",
      publicUrl: "https://task.example.test",
      clock: () => f.now + 120_000,
    });
    const delivery = abandoned.run();
    const message = await pending;
    const replacementTime = f.now + 240_000;
    f.time(replacementTime);
    await f.worker.run();
    expect(f.sent.map(({ messageId }) => messageId)).toEqual([message.messageId]);
    failDelivery(new Error("worker lost"));
    await delivery;
    expect(await app.db.prepare("SELECT delivered_at,attempts,last_error FROM event_queue WHERE id=?").get(id)).toEqual(
      {
        delivered_at: replacementTime,
        attempts: 2,
        last_error: null,
      },
    );
  });

  test("an expired final attempt exhausts the retry budget", async () => {
    const f = await fixture();
    const id = await f.queue(f.now - 16 * 60_000);
    await app.db
      .prepare("UPDATE event_queue SET attempts=10,lease_until=?,next_attempt_at=? WHERE id=?")
      .run(f.now, f.now - 5000, id);
    await f.worker.run();
    expect(f.sent).toHaveLength(0);
    expect(await app.db.prepare("SELECT lease_until,last_error FROM event_queue WHERE id=?").get(id)).toEqual({
      lease_until: null,
      last_error: "Email retries exhausted",
    });
  });
});
