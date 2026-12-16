import { installationProfile } from "@yourworkspace/tokens/palettes";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const api = "http://localhost:3000";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "installed-appearance",
      transformIndexHtml: (html) =>
        html.replace(
          /<html([^>]*)>/,
          (_match, attrs) =>
            `<html${attrs} data-yws-palette="${installationProfile.palette}" data-yws-color-mode="${installationProfile.colorMode}" data-theme="${String(installationProfile.colorMode) === "adaptive" ? "auto" : installationProfile.colorMode}">`,
        ),
    },
  ],
  resolve: { conditions: ["development"] },
  server: {
    port: 5173,
    proxy: { "^/API/?(?:\\?|$)": api, "/api": api, "/health": api, "/dev/yourspace": api },
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
  },
});
