import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTestApp } from "./helpers.js";

test("browser entry points have a content policy and authenticated API responses are not cached", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "yourtask-security-web-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>YourTask</title>");
  const app = await createTestApp({}, { webRoot });
  try {
    for (const url of ["/", "/index.html", "/tickets/AOS-418"]) {
      const response = await app.inject({ url, headers: { accept: "text/html" } });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers["content-type"], url).toContain("text/html");
      expect(response.headers["content-security-policy"], url).toContain("script-src 'self'");
      expect(response.headers["content-security-policy"], url).toContain("frame-ancestors 'none'");
      expect(response.headers["x-content-type-options"], url).toBe("nosniff");
      expect(response.headers["referrer-policy"], url).toBe("no-referrer");
    }

    const denied = await app.inject({ url: "/api/v1/me" });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers["cache-control"]).toBe("no-store");
    expect(denied.headers["x-content-type-options"]).toBe("nosniff");
  } finally {
    await app.close();
    await rm(webRoot, { recursive: true, force: true });
  }
});
