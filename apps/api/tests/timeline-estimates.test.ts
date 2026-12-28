import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, test, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import type { TimelineEstimate } from "@yourtask/contracts";
import { eq } from "drizzle-orm";
import { createTestApp, signIn, csrf, type Client } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { timelineEstimates, type EstimateRow } from "../src/integrations/timeline-estimates.js";
const signer = generateKeyPairSync("ed25519"),
  publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
let app: FastifyInstance, admin: Client, viewer: typeof users.$inferSelect, rows: (EstimateRow & { key: string })[];
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function authorization() {
  const now = Math.floor(Date.now() / 1000),
    body =
      encode({ alg: "EdDSA", typ: "yourtask-delegation+jwt" }) +
      "." +
      encode({
        iss: "yourdash",
        aud: "urn:yourtask:yourdash:work",
        scope: "work:read",
        sub: "ys-test-anna",
        iat: now,
        exp: now + 45,
      });
  return "Bearer " + body + "." + sign(null, Buffer.from(body), signer.privateKey).toString("base64url");
}
beforeEach(async () => {
  app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  admin = (await signIn(app, { login: "admin" })).user;
  await signIn(app, { login: "anna" });
  await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-anna')").run();
  viewer = (await orm(app.db).select().from(users).where(eq(users.yourspaceSubject, "ys-test-anna")).get())!;
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES('st02-reader','profile-member','person',?,'space-production',0)",
    )
    .run(viewer.id);
  const now = Date.now();
  await app.db
    .prepare(
      "INSERT INTO estimate_scales(id,key,name,kind,created_at,updated_at) VALUES('st02-scale','st02_scale','Synthetic rough','ordinal',?,?)",
    )
    .run(now, now);
  await app.db
    .prepare(
      "INSERT INTO estimate_scale_values(id,scale_id,label,position) VALUES('st02-m','st02-scale','M',0),('st02-l','st02-scale','L',1)",
    )
    .run();
  await app.db
    .prepare(
      "INSERT INTO ticket_fields(id,key,name,kind,scale_id,created_at,updated_at) VALUES('st02-field','rough_scope','Rough scope','estimate','st02-scale',?,?)",
    )
    .run(now, now);
  await app.db
    .prepare("INSERT INTO ticket_type_fields(type_id,field_id,position) VALUES('type-story','st02-field',99)")
    .run();
  await insertLoadTickets(app.db, "space-production", 3, (i) => ({
    statusId: "status-story-backlog",
    title: "TimelineEstimatesSynthetic" + i,
    fields:
      i === 2 ? { rough_scope: "missing-option", estimate_days: null } : { rough_scope: "st02-m", estimate_days: 5 },
  }));
  rows = (await app.db
    .prepare(
      "SELECT id,key,type_id,space_id,field_values FROM tickets WHERE title LIKE 'TimelineEstimatesSynthetic%' ORDER BY title",
    )
    .all()) as typeof rows;
});
afterEach(async () => app?.close());
async function read(q = `key in (${rows.map((r) => JSON.stringify(r.key)).join(",")})`) {
  const response = await app.inject({
    url: "/api/v1/integrations/yourdash/tickets?" + new URLSearchParams({ q }),
    headers: { authorization: authorization() },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    items: {
      key: string;
      titleOnly: boolean;
      timeline?: { dimensions: { estimates: TimelineEstimate[] } };
    }[];
  };
}
test("real delegated API keeps simultaneous raw rough and detailed estimates; unknown converter is not a fabricated day range", async () => {
  const result = await read(),
    estimates = result.items.find((r) => r.key === rows[0]!.key)!.timeline!.dimensions.estimates;
  expect(estimates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fieldId: "st02-field",
        fieldKey: "rough_scope",
        kind: "rough",
        value: "st02-m",
        valueLabel: "M",
        scaleKey: "st02_scale",
        unit: null,
        minDays: null,
        maxDays: null,
      }),
      expect.objectContaining({
        fieldId: "field-estimate-days",
        kind: "detailed",
        value: 5,
        valueLabel: "5",
        scaleKey: "days",
        unit: "дн.",
        minDays: 5,
        maxDays: 5,
      }),
    ]),
  );
  expect(result.items.find((r) => r.key === rows[1]!.key)!.timeline!.dimensions.estimates).toEqual([]);
  await app.db
    .prepare(
      "INSERT INTO estimate_converter_entries(id,space_id,scale_id,value_id,min_days,max_days) VALUES('st02-default',NULL,'st02-scale','st02-m',4,8)",
    )
    .run();
  expect(
    (await read()).items
      .find((r) => r.key === rows[0]!.key)!
      .timeline!.dimensions.estimates.find((e) => e.fieldId === "st02-field"),
  ).toMatchObject({ valueLabel: "M", minDays: 4, maxDays: 8 });
  await app.db
    .prepare(
      "INSERT INTO estimate_converter_entries(id,space_id,scale_id,value_id,min_days,max_days) VALUES('st02-own','space-production','st02-scale','st02-m',6,9)",
    )
    .run();
  expect(
    (await read()).items
      .find((r) => r.key === rows[0]!.key)!
      .timeline!.dimensions.estimates.find((e) => e.fieldId === "st02-field"),
  ).toMatchObject({ minDays: 6, maxDays: 9 });
});
test("real field mask removes estimate and conversion metadata; title-only and hidden tickets expose none", async () => {
  await app.db.prepare("INSERT INTO field_masks(field_id,profile_id) VALUES('st02-field','profile-member')").run();
  expect(
    (await read()).items.find((r) => r.key === rows[0]!.key)!.timeline!.dimensions.estimates.map((e) => e.fieldId),
  ).toEqual(["field-estimate-days"]);
  let item = (await admin.request("GET", "/api/v1/tickets/" + rows[2]!.key)).json();
  const update = async (visibility: string) => {
    const response = await admin.request(
      "PUT",
      `/api/v1/tickets/${rows[2]!.key}/visibility`,
      { version: item.version, visibility, allow: [] },
      await csrf(admin),
    );
    expect(response.statusCode, response.body).toBe(200);
    item = (await admin.request("GET", "/api/v1/tickets/" + rows[2]!.key)).json();
  };
  await update("title_only");
  const title = (await read("")).items.find((r) => r.key === rows[2]!.key)!;
  expect(title.titleOnly).toBe(true);
  expect(title.timeline).toBeUndefined();
  await update("hidden");
  expect((await read()).items.some((r) => r.key === rows[2]!.key)).toBe(false);
});
test("estimate SQL count is constant across tickets and spaces, without per-row converter lookup", async () => {
  const count = async (items: EstimateRow[]) => {
    let calls = 0;
    const db = new Proxy(app.db, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            calls++;
            return target.prepare(sql);
          };
        return Reflect.get(target, key);
      },
    });
    await timelineEstimates(db, viewer, items, new Map());
    return calls;
  };
  const one = await count([rows[0]!]),
    many = await count(
      Array.from({ length: 40 }, (_, i) => ({ ...rows[0]!, id: "synthetic-" + i, space_id: "synthetic-space-" + i })),
    );
  expect(many).toBe(one);
  expect(one).toBeLessThanOrEqual(4);
});

test("roadmap complexity follows renamed configured estimate metadata without default size or scale assumptions", async () => {
  const { roadmapDimensions } = await import("../src/integrations/roadmap-dimensions.js");
  const { ticketService } = await import("../src/tickets/service.js");
  // Rename metadata while retaining the stored value identity. Replacing
  // the scale's label list is a separate API operation, not a value rename.
  const renamed = await admin.request(
    "PATCH",
    "/api/v1/estimate-scales/st02-scale",
    {
      valueEntries: [
        { id: "st02-m", label: "Small" },
        { id: "st02-l", label: "Large" },
      ],
    },
    await csrf(admin),
  );
  expect(renamed.statusCode, renamed.body).toBe(200);
  const dimensions = await roadmapDimensions(
    app.db,
    ticketService(app.db, "AOS"),
    viewer,
    rows.map((r) => r.id),
  );
  expect(dimensions.get(rows[0]!.id)?.size).toBe("Small");
  expect(dimensions.get(rows[0]!.id)?.estimates.find((e) => e.fieldId === "st02-field")).toMatchObject({
    scaleId: "st02-scale",
    value: "st02-m",
    valueLabel: "Small",
  });
  expect(dimensions.get(rows[1]!.id)?.size).toBeNull();
  const fieldMask = await admin.request(
    "PUT",
    "/api/v1/access/masks/st02-field",
    { profileIds: ["profile-member"] },
    await csrf(admin),
  );
  expect(fieldMask.statusCode, fieldMask.body).toBe(204);
  expect(
    (await roadmapDimensions(app.db, ticketService(app.db, "AOS"), viewer, [rows[0]!.id])).get(rows[0]!.id)?.size,
  ).toBeNull();
});

test("scale stable edits retain IDs on rename/reorder and never reassign removed or legacy values", async () => {
  const patch = async (body: unknown) =>
    admin.request("PATCH", "/api/v1/estimate-scales/st02-scale", body, await csrf(admin));
  let response = await patch({
    valueEntries: [
      { id: "st02-l", label: "Large" },
      { id: "st02-m", label: "Small" },
    ],
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().values).toEqual([
    { id: "st02-l", label: "Large" },
    { id: "st02-m", label: "Small" },
  ]);
  response = await patch({
    valueEntries: [
      { id: "foreign", label: "Bad" },
      { id: "st02-m", label: "Small" },
    ],
  });
  expect(response.statusCode).toBe(400);
  response = await patch({
    valueEntries: [
      { id: "st02-m", label: "Small" },
      { id: "st02-m", label: "Duplicate" },
    ],
  });
  expect(response.statusCode).toBe(400);
  response = await patch({ values: ["Small", "Fresh"] });
  expect(response.statusCode, response.body).toBe(200);
  const fresh = response.json().values.find((v: { label: string }) => v.label === "Fresh");
  expect(fresh.id).not.toBe("st02-l");
  expect(response.json().values[0].id).toBe("st02-m");
  response = await patch({ valueEntries: [{ id: fresh.id, label: "Fresh" }, { label: "New" }] });
  expect(response.statusCode, response.body).toBe(200);
  const raw = (await app.db.prepare("SELECT field_values FROM tickets WHERE id=?").get(rows[0]!.id)) as {
    field_values: string;
  };
  expect(JSON.parse(raw.field_values).rough_scope).toBe("st02-m");
  expect(
    (await read()).items
      .find((r) => r.key === rows[0]!.key)!
      .timeline!.dimensions.estimates.some((e) => e.fieldId === "st02-field"),
  ).toBe(false);
});
