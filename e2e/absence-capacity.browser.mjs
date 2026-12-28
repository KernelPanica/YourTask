// Isolated fixture only: memory DB, temporary web build, ephemeral loopback listener.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { chromium, expect } from "@playwright/test";
import { createTestApp, signIn, csrf } from "../apps/api/tests/helpers.ts";
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const app = await createTestApp(
  {
    publicUrl: origin,
    workloadCapacity: {
      fields: { startMinute: "capacity_start", endMinute: "capacity_end", substitute: "capacity_backup" },
    },
  },
  { webRoot: process.env.CAPACITY_WEB_ROOT ?? "/tmp/aos-capacity-task-web-20261228" },
);
let browser;
try {
  const admin = (await signIn(app, { login: "admin" })).user;
  const api = async (method, url, payload) => {
    const r = await admin.request(method, url, payload, await csrf(admin));
    assert.ok(r.statusCode < 300, r.body);
    return r.json();
  };
  const me = await api("GET", "/api/v1/me");
  await api("PATCH", "/api/v1/me", { locale: "en" });
  await app.db
    .prepare("INSERT INTO user_onboarding(user_id,visited_at) VALUES(?,0) ON CONFLICT(user_id) DO NOTHING")
    .run(me.user.id);
  const type = (await api("GET", "/api/v1/ticket-types")).items.find((t) => t.id === "type-absence");
  const fields = [];
  for (const [key, name, kind] of [
    ["capacity_start", "Absence local start minute", "number"],
    ["capacity_end", "Absence local end minute", "number"],
    ["capacity_backup", "Backup person", "person"],
  ])
    fields.push((await api("POST", "/api/v1/fields", { key, name, kind, multiple: false })).id);
  await api("PATCH", "/api/v1/ticket-types/type-absence", { fieldIds: [...type.fieldIds, ...fields] });
  const ticket = await api("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-absence",
    title: "Synthetic capacity editor",
    startDate: "2027-01-04",
    endDate: "2027-01-04",
    people: { assigneeIds: [me.user.id] },
  });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ executablePath: "/usr/bin/chromium", chromiumSandbox: true });
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies(
      admin.jar
        .header()
        .split("; ")
        .map((p) => {
          const i = p.indexOf("=");
          return { name: p.slice(0, i), value: p.slice(i + 1), url: origin };
        }),
    );
    const page = await context.newPage();
    await page.goto(`${origin}/tickets/${ticket.key}`);
    const card = page
      .locator(".ui-card")
      .filter({ has: page.getByRole("heading", { name: "Absence period", exact: true }) });
    await card.getByRole("button", { name: "Edit", exact: true }).click();
    const start = page.getByLabel("Absence local start minute", { exact: true }),
      end = page.getByLabel("Absence local end minute", { exact: true });
    await start.fill(width === 1366 ? "540" : "0");
    await end.fill("780");
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => (await api("GET", `/api/v1/tickets/${ticket.key}`)).values.capacity_start)
      .toBe(width === 1366 ? 540 : 0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Absence period", exact: true })).toBeVisible();
    await context.close();
  }
  console.log("Task ordinary typed capacity editor saved/reloaded at1366/390, including numeric zero.");
} finally {
  await browser?.close();
  await app.close();
}
