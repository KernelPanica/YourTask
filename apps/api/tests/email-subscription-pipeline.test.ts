import { expect, test } from "vitest";
import type { SavedFilter, Space, Ticket, TicketType } from "@yourtask/contracts";
import { createEmailWorker, type EmailMessage } from "../src/notifications/email.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql.js";
import { filterSubscriptions } from "../src/tql/subscriptions.js";
import { createTestApp, csrf, signIn } from "./helpers.js";

test("a saved filter sends one email for a new visible match and omits a match hidden before delivery", async () => {
  const mail: EmailMessage[] = [];
  const transport = { send: async (message: EmailMessage) => void mail.push(message) };
  const from = "notifications@yourtask.test";
  const publicUrl = "https://yourtask.test";
  const app = await createTestApp(
    { publicUrl, notificationEmail: { sendmailPath: "/test/sendmail", from, batchMinutes: 15 } },
    { notificationEmailTransport: transport },
  );
  try {
    const admin = (await signIn(app, { login: "admin" })).user;
    const anna = (await signIn(app, { login: "anna" })).user;
    const spaces = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>().items;
    const types = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>().items;
    const spaceId = spaces.find((space) => space.slug === "production")!.id;
    const typeId = types.find((type) => type.key === "story")!.id;
    const createTicket = async (title: string) => {
      const response = await admin.request("POST", "/api/v1/tickets", { spaceId, typeId, title }, await csrf(admin));
      expect(response.statusCode, response.body).toBe(201);
      const ticket = response.json<Ticket>();
      await app.db.prepare("UPDATE tickets SET priority = 'highest' WHERE id = ?").run(ticket.id);
      return ticket;
    };
    const old = await createTicket("Existing match");
    const filter = await admin.request(
      "POST",
      "/api/v1/filters",
      { name: "Urgent", query: "priority = highest", spaceId, shared: true },
      await csrf(admin),
    );
    expect(filter.statusCode, filter.body).toBe(201);
    const settings = await anna.request(
      "PUT",
      "/api/v1/me/notification-settings",
      { email: { enabled: true, mode: "batched", timeZone: "UTC" } },
      await csrf(anna),
    );
    expect(settings.json()).toMatchObject({ email: { enabled: true, available: true } });
    const subscription = await anna.request(
      "PUT",
      `/api/v1/filters/${filter.json<SavedFilter>().id}/subscription`,
      undefined,
      await csrf(anna),
    );
    expect(subscription.statusCode, subscription.body).toBe(200);
    const visible = await createTicket("New visible match");
    const hidden = await createTicket("New private match");
    const scanner = filterSubscriptions(app.db, tqlService(app.db, ticketService(app.db, "AOS")));
    expect((await scanner.scan()).matched).toBe(2);
    const accessChange = await admin.request(
      "PUT",
      `/api/v1/tickets/${hidden.key}/visibility`,
      { version: hidden.version, visibility: "hidden" },
      await csrf(admin),
    );
    expect(accessChange.statusCode, accessChange.body).toBe(200);
    const worker = createEmailWorker(app.db, { transport, from, publicUrl, clock: () => Date.now() + 16 * 60_000 });
    await worker.run();
    await worker.run();
    await worker.close();
    expect(mail).toHaveLength(1);
    expect(mail[0]?.text).toContain(`${publicUrl}/tickets/${visible.key}`);
    expect(mail[0]?.text).not.toContain(hidden.key);
    expect(mail[0]?.text).not.toContain(old.key);
  } finally {
    await app.close();
  }
});
