import { defineConfig } from "@playwright/test";
import base from "../playwright.config";
export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: "aos-st11.spec.ts",
  webServer: undefined,
  timeout: 240000,
  use: { ...base.use, baseURL: "http://127.0.0.1:17476" },
});
