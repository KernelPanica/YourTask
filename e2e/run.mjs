// Specs share a server within a file. Across files, earlier changes to real
// boards, permissions and workflows must not become the next spec's seed.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
const options = process.argv.slice(2);
function run(args, env = process.env) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Browser run interrupted by ${result.signal}`);
  return result.status;
}

// Keep explicit Playwright selections, including CI's separate first visit,
// on the caller's fixture. Never reset a caller-provided data directory.
if (options.length || process.env.YOURTASK_E2E_DATA_DIR) {
  process.exit(run([cli, "test", ...options]));
}

const specs = readdirSync("e2e", { recursive: true })
  .filter((name) => name.endsWith(".spec.ts"))
  .sort();
if (!specs.length) throw new Error("No browser specs found");
if (process.env.YOURTASK_E2E_PREBUILT !== "1") {
  const build = run([process.env.npm_execpath, "run", "build"]);
  if (build !== 0) process.exit(build);
}

const failed = [];
for (const spec of specs) {
  const name = spec.slice(0, -".spec.ts".length);
  const env = {
    ...process.env,
    YOURTASK_E2E_PREBUILT: "1",
    PLAYWRIGHT_HTML_OUTPUT_DIR: join(process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? "playwright-report", name),
  };
  if (spec === "aos-navigation-tour.spec.ts") env.YOURTASK_E2E_ONBOARDING = "1";
  const status = run([cli, "test", join("e2e", spec), "--output", join("test-results", name)], env);
  if (status !== 0) failed.push(spec);
}
if (failed.length) {
  console.error("Failed browser suites", failed);
  process.exitCode = 1;
}
