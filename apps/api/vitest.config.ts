import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { conditions: ["development"] },
  test: {
    environment: "node",
    env: { NODE_ENV: "test" },
    testTimeout: process.env.TEST_POSTGRES_SUITE_URL ? 30000 : 5000,
    hookTimeout: process.env.TEST_POSTGRES_SUITE_URL ? 30000 : 10000,
  },
});
