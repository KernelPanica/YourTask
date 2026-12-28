import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test } from "vitest";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { makeReader } from "./scenario-rights.js";

const signer = generateKeyPairSync("ed25519");
const publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function assertion(subject = "ys-test-admin", write = false) {
  const now = Math.floor(Date.now() / 1000);
  const value =
    encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" }) +
    "." +
    encode({
      iss: "yourdash",
      sub: subject,
      iat: now,
      exp: now + 45,
      aud: "urn:yourtask:yourdash:work" + (write ? "-write" : ""),
      scope: write ? "work:write" : "work:read",
    });
  return "Bearer " + value + "." + sign(null, Buffer.from(value), signer.privateKey).toString("base64url");
}
const base = "/api/v1/integrations/yourdash/tracked-products";
const definition = { name: "Local product", metric: "Progress", unit: "%", target: "100", spaceId: "space-production" };

test("delegated products share Task ACL, schemas, journal filters, hooks and release writes", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    await app.db
      .prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-anna')")
      .run();
    const admin = (await signIn(app, { login: "admin" })).user;
    const reader = (await signIn(app, { login: "anna" })).user;
    await makeReader(app, reader);
    const call = (
      method: "GET" | "POST" | "PATCH",
      path = "",
      payload?: object,
      subject = "ys-test-admin",
      write = method !== "GET",
    ) =>
      app.inject({
        method,
        url: base + path,
        headers: { authorization: assertion(subject, write) },
        ...(payload ? { payload } : {}),
      });
    expect((await call("POST", "", definition, undefined, false)).statusCode).toBe(401);
    const created = await call("POST", "", definition);
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    const catalogue = await call("GET");
    expect(catalogue.statusCode, catalogue.body).toBe(200);
    expect(catalogue.headers["cache-control"]).toBe("no-store");
    expect(catalogue.json().items.map((item: { id: string }) => item.id)).toContain(id);
    const allowed = new Set([
      ...catalogue.json().creatableSpaceIds,
      ...catalogue.json().items.map((item: { spaceId: string }) => item.spaceId),
    ]);
    expect(
      catalogue.json().spaces.every((space: { id: string; name: string }) => allowed.has(space.id) && space.name),
    ).toBe(true);
    expect(catalogue.json().linkTypes.length).toBeGreaterThan(0);
    const readable = await call("GET", "/" + id, undefined, "ys-test-anna");
    expect(readable.statusCode, readable.body).toBe(200);
    expect(readable.json()).toMatchObject({ canManage: false, canConnect: false, sources: [] });
    const denied = await call("PATCH", "/" + id, { ...definition, version: 1 }, "ys-test-anna");
    expect(denied.statusCode, denied.body).toBe(403);
    const stage = await call("POST", "/" + id + "/stages", { name: "Build", kind: "stage" });
    expect(stage.statusCode, stage.body).toBe(201);
    const stageId = stage.json().id;
    const entry = await call("POST", "/" + id + "/entries", { eventId: "manual", body: "Local", value: "10", stageId });
    expect(entry.statusCode, entry.body).toBe(200);
    const filtered = await call("GET", `/${id}?stage=${stageId}&entry=${entry.json().id}`);
    expect(filtered.statusCode, filtered.body).toBe(200);
    expect(filtered.json().entries).toHaveLength(1);
    expect(filtered.json().selected.id).toBe(entry.json().id);
    const hook = await call("POST", "/" + id + "/sources", { name: "Synthetic sale", kind: "sale", mode: "add" });
    expect(hook.statusCode, hook.body).toBe(201);
    expect(new URL(hook.json().endpoint).pathname).toBe("/api/v1/progress-events/" + hook.json().source.id);
    const paused = await call("PATCH", `/${id}/sources/${hook.json().source.id}`, { state: "paused" });
    expect(paused.statusCode, paused.body).toBe(200);
    expect((await call("GET", "/" + id)).body).not.toContain(hook.json().secret);
    const epic = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Synthetic release", spaceId: definition.spaceId, typeId: "type-epic" },
      await csrf(admin),
    );
    expect(epic.statusCode, epic.body).toBe(201);
    const release = await call("POST", `/${id}/stages`, {
      name: "Release",
      kind: "release",
      ticketKey: epic.json().key,
    });
    expect(release.statusCode, release.body).toBe(201);
    const releasePath = `/${id}/stages/${release.json().id}/release`;
    const planTypeId = catalogue.json().linkTypes[0].id;
    const preview = await call("GET", releasePath + "?planTypeId=" + planTypeId);
    expect(preview.statusCode, preview.body).toBe(200);
    const confirmation = {
      planTypeId,
      snapshot: preview.json().snapshot,
      excludedKeys: [],
      statusId: "status-epic-done",
      outcome: "done",
      eventId: "release-one",
    };
    expect((await call("POST", releasePath, confirmation, undefined, false)).statusCode).toBe(401);
    const published = await call("POST", releasePath, confirmation);
    expect(published.statusCode, published.body).toBe(200);
    expect((await call("POST", releasePath, confirmation)).json().repeated).toBe(true);
    const changed = await call("PATCH", "/" + id, {
      name: "Updated",
      metric: definition.metric,
      unit: definition.unit,
      target: "200",
      version: 1,
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await call("PATCH", "/" + id, { ...definition, version: 1 })).statusCode).toBe(409);
    await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE yourspace_subject='ys-test-admin'").run();
    expect((await call("GET")).statusCode).toBe(403);
    expect((await call("POST", "", definition)).statusCode).toBe(403);
  } finally {
    await app.close();
  }
}, 30000);
