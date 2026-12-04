import { readFile, writeFile, rm } from "node:fs/promises";

async function main() {
  const health = new URL(process.env.YOURTASK_HEALTH_URL ?? "");
  const webhook = new URL(process.env.YOURTASK_OPS_WEBHOOK ?? "");
  const state = process.env.YOURTASK_PROBE_STATE;
  if (health.protocol !== "https:" || webhook.protocol !== "https:" || !state)
    throw new Error("Set HTTPS health and webhook URLs and a writable probe state path");
  let healthy = false;
  try {
    const response = await fetch(health, { redirect: "error", signal: AbortSignal.timeout(5000) });
    const body = response.ok ? await response.json() : null;
    if (!response.ok) await response.body?.cancel();
    healthy = body?.status === "ok" && body?.database === "ok";
  } catch {
    // An unreachable host or an unexpected health response is an outage.
  }
  if (healthy) {
    await rm(state, { force: true });
    return;
  }
  const now = Date.now();
  const lastAlert = Number(
    await readFile(state, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return 0;
    }),
  );
  if (now - lastAlert >= 3_600_000) {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "YourTask", checkedAt: new Date(now).toISOString(), issues: ["availability"] }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Operations webhook refused availability alert");
    await writeFile(state, String(now), { mode: 0o600 });
  }
  process.exitCode = 1;
}

main().catch(() => {
  process.stderr.write("YourTask availability probe or alert delivery failed\n");
  process.exitCode = 2;
});
