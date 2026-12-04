import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const chromium = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((path) =>
  existsSync(path),
);

export default defineConfig({
  testDir: "./acceptance",
  testMatch: "**/*.spec.ts",
  workers: 1,
  use: {
    locale: "ru-RU",
    viewport: { width: 1440, height: 960 },
    trace: "retain-on-failure",
    launchOptions: chromium && !process.env.CI ? { executablePath: chromium } : {},
  },
});
