import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const systemChromium = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((path) =>
  existsSync(path),
);
const port = Number(process.env.YOURTASK_E2E_PORT ?? "3100");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid YOURTASK_E2E_PORT");
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    actionTimeout: 12_000,
    headless: true,
    locale: "ru-RU",
    trace: "retain-on-failure",
    launchOptions: systemChromium && !process.env.CI ? { executablePath: systemChromium } : {},
  },
  webServer: {
    command: process.env.YOURTASK_E2E_PREBUILT === "1" ? "node e2e/server.mjs" : "npm run build && node e2e/server.mjs",
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
