// Run after npm -w @yourtask/web run build:
// node --conditions development --import tsx tools/api-keys.browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createApp } from "../apps/api/src/app.ts";
import { testConfig } from "../apps/api/src/config.ts";
import { TEST_OTP, TEST_PASSWORD } from "../apps/api/src/testing/accounts.ts";
const probe = createServer();
await new Promise((accept) => probe.listen(0, "127.0.0.1", accept));
const port = probe.address().port;
await new Promise((accept) => probe.close(accept));
const base = `http://127.0.0.1:${port}`;
const webRoot = fileURLToPath(new URL("../apps/web/dist/", import.meta.url));
const app = await createApp({ config: testConfig({ publicUrl: base, yourwiki: { mode: "off" } }), webRoot });
let browser;

async function enterProvider(page, login) {
  const loginPage = await page.goto(base + "/API");
  assert.equal(new URL(loginPage.request().redirectedFrom().url()).pathname, "/API");
  assert.equal(new URL(page.url()).pathname, "/login");
  assert.equal(new URL(page.url()).searchParams.get("returnTo"), "/API");
  const link = page.locator('a[href^="/api/v1/auth/login"]');
  await link.click();
  await page.getByLabel("Логин / Login", { exact: true }).fill(login);
  await page.getByLabel("Пароль / Password", { exact: true }).fill(TEST_PASSWORD);
  return page.getByRole("button", { name: "Войти / Sign in", exact: true });
}

try {
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  assert.deepEqual(await context.cookies(), []);
  const page = await context.newPage(),
    errors = [];
  let cssLoaded = false,
    adminSignedIn = false,
    posts = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const url = message.location().url,
      text = message.text();
    if (message.type() !== "error" || url.endsWith("/favicon.ico")) return;
    if (!adminSignedIn && url === base + "/api/v1/me" && /status of 401\b/.test(text)) return;
    errors.push({ message: text, url });
  });
  page.on("response", (response) => {
    if (response.url().endsWith("/api/assets/sdk-api-keys.css") && response.status() === 200) cssLoaded = true;
  });
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/API") posts++;
  });
  await (await enterProvider(page, "admin")).click();
  await page.getByLabel("Код / Code", { exact: true }).fill(TEST_OTP);
  const [management] = await Promise.all([
    page.waitForResponse((response) => response.url() === base + "/API" && response.status() === 200),
    page.getByRole("button", { name: "Подтвердить / Verify", exact: true }).click(),
  ]);
  assert.match(management.request().redirectedFrom().url(), /\/api\/v1\/auth\/callback/);
  adminSignedIn = true;
  await page.getByRole("heading", { name: "Ключи API", exact: true }).waitFor();
  const user = await (await context.request.get(base + "/api/v1/me")).json();
  assert.equal(user.user.role, "superadmin");
  assert.equal(user.session.mfa, true);
  const spaces = (await (await context.request.get(base + "/api/v1/spaces")).json()).items;
  const types = (await (await context.request.get(base + "/api/v1/ticket-types")).json()).items;
  const created = await context.request.post(base + "/api/v1/tickets", {
    headers: { "x-yourtask-csrf": user.csrfToken },
    data: {
      spaceId: spaces.find((space) => space.slug === "production").id,
      typeId: types.find((type) => type.key === "task").id,
      title: "Browser API fixture",
    },
  });
  assert.equal(created.status(), 201);
  const ticket = await created.json();
  const memberContext = await browser.newContext();
  assert.deepEqual(await memberContext.cookies(), []);
  const memberPage = await memberContext.newPage();
  const enterMember = await enterProvider(memberPage, "anna");
  const [denied] = await Promise.all([
    memberPage.waitForResponse((response) => response.url() === base + "/API" && response.status() === 403),
    enterMember.click(),
  ]);
  assert.match(denied.request().redirectedFrom().url(), /\/api\/v1\/auth\/callback/);
  assert.equal((await denied.json()).code, "forbidden");
  assert.equal((await (await memberContext.request.get(base + "/api/v1/me")).json()).user.role, "member");
  assert.equal(await memberPage.getByRole("button", { name: "Выдать ключ", exact: true }).count(), 0);
  await memberContext.close();

  await page.locator('input[name="grant.space.space-production"]').check();
  await page.locator('input[name="label"]').fill("Browser fixture");
  await page.getByLabel("Действует до (UTC)", { exact: true }).fill("2100-05-01T10:30");
  await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/API" && response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "Выдать ключ", exact: true }).click(),
  ]);
  const issued = page.getByLabel("Новый ключ", { exact: true });
  await issued.waitFor();
  const token = await issued.inputValue();
  assert.match(token, /^ytt_[A-Za-z0-9_-]{43}$/);
  assert.equal(
    (
      await context.request.get(base + "/api/v1/external/tickets/" + ticket.key, {
        headers: { authorization: "Bearer " + token },
      })
    ).status(),
    200,
  );
  await page.goto(base + "/API");
  assert.equal(await page.getByLabel("Новый ключ", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Browser fixture", { exact: true }).count(), 1);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/API" && response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "Отозвать", exact: true }).click(),
  ]);
  await page.getByText(/Отозван/).waitFor();
  assert.equal(
    (
      await context.request.get(base + "/api/v1/external/tickets/" + ticket.key, {
        headers: { authorization: "Bearer " + token },
      })
    ).status(),
    401,
  );
  assert.equal(posts, 2);
  assert.equal(cssLoaded, true);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: "/tmp/yourtask-api-keys-browser.png", fullPage: true });
  console.log(
    "PASS Chromium /API: anonymous redirect, provider login + MFA, return to /API, member denied, CSS/CSP, issue/read/revoke, responsive layout",
  );
} finally {
  await browser?.close();
  await app.close();
}
