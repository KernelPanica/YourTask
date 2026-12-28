import { defineConfig } from "@playwright/test";
import base from "../playwright.config";
export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: "aos-st11.spec.ts",
  webServer: undefined,
  projects: [{ name: "st11-task-dash", metadata: { st11Dash: true } }],
  timeout: 240000,
  use: { ...base.use, baseURL: "http://127.0.0.1:17476" },
});
