import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test } from "vitest";
import { createTestApp, csrf, signIn } from "./helpers.js";
import type { Ticket } from "@yourtask/contracts";

const endpoint = "/api/v1/integrations/yourdash/people";
const signer = generateKeyPairSync("ed25519");
const otherSigner = generateKeyPairSync("ed25519");
const publicKey = signer.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function assertion(
  overrides: Record<string, unknown> = {},
  key = signer.privateKey,
  header = { alg: "EdDSA", typ: "yourtask-delegation+jwt" },
) {
  const now = Math.floor(Date.now() / 1000);
  const content = `${encode(header)}.${encode({
    iss: "yourdash",
    aud: "urn:yourtask:yourdash:people",
    scope: "people:read",
    sub: "linked-dash-viewer",
    iat: now,
    exp: now + 45,
    ...overrides,
  })}`;
  return `Bearer ${content}.${sign(null, Buffer.from(content), key).toString("base64url")}`;
}

test("the route is disabled without a pinned YourDash public key", async () => {
  const app = await createTestApp();
  try {
    const response = await app.inject({ url: endpoint, headers: { authorization: assertion() } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "integration_unavailable" });
    expect(response.headers["cache-control"]).toBe("no-store");
  } finally {
    await app.close();
  }
});

test("only a valid short-lived assertion from YourDash selects the linked viewer", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    app.db
      .prepare(
        "INSERT INTO users (id,yourspace_subject,name,created_at,updated_at) VALUES ('dash-viewer','linked-dash-viewer','Viewer',0,0)",
      )
      .run();
    const request = (authorization?: string) =>
      app.inject({
        url: endpoint,
        headers: { ...(authorization ? { authorization } : {}), "x-viewer-sub": "other-user" },
      });

    const now = Math.floor(Date.now() / 1000);
    for (const invalid of [
      undefined,
      "Bearer oidc-access-token",
      assertion({ iss: "yourspace" }),
      assertion({ aud: "yourdash" }),
      assertion({ scope: "profile-org:read" }),
      assertion({ sub: "" }),
      assertion({ iat: now - 61, exp: now - 1 }),
      assertion({ iat: now + 30, exp: now + 60 }),
      assertion({ exp: now + 600 }),
      assertion({}, otherSigner.privateKey),
      assertion({}, signer.privateKey, { alg: "EdDSA", typ: "JWT" }),
      assertion() + ".extra",
    ]) {
      const response = await request(invalid);
      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("no-store");
    }

    const unlinked = await request(assertion({ sub: "unknown-viewer" }));
    expect(unlinked.statusCode).toBe(403);
    const response = await request(assertion());
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      items: [
        { id: "dash-viewer", subject: "linked-dash-viewer", name: "Viewer", wipLimit: null, teams: [], guilds: [] },
      ],
    });

    app.db.prepare("UPDATE users SET deactivated_at = 1 WHERE id = 'dash-viewer'").run();
    expect((await request(assertion())).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test("YourDash work delegation reuses viewer ACL for search and history", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    app.db.prepare("UPDATE users SET is_test = 0 WHERE yourspace_subject IN ('ys-test-admin', 'ys-test-ben')").run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: ben } = await signIn(app, { login: "ben" });
    const create = async (title: string, spaceId: string, dates: { startDate?: string; endDate?: string } = {}) => {
      const result = await admin.request(
        "POST",
        "/api/v1/tickets",
        { title, spaceId, typeId: "type-task" },
        await csrf(admin),
      );
      expect(result.statusCode, result.body).toBe(201);
      const ticket = result.json<Ticket>();
      if (Object.keys(dates).length) {
        const dated = await admin.request(
          "PATCH",
          `/api/v1/tickets/${ticket.key}`,
          { version: ticket.version, ...dates },
          await csrf(admin),
        );
        expect(dated.statusCode, dated.body).toBe(200);
        return dated.json<Ticket>();
      }
      return ticket;
    };
    const visible = await create("DashAudit visible", "space-core", {
      startDate: "2026-12-01",
      endDate: "2026-12-12",
    });
    const hidden = await create("DashAudit restricted", "space-direction");
    const titleOnly = await create("DashAudit title only", "space-core");
    const changed = await admin.request(
      "PUT",
      `/api/v1/tickets/${titleOnly.key}/visibility`,
      {
        version: titleOnly.version,
        visibility: "title_only",
        allow: [],
      },
      await csrf(admin),
    );
    expect(changed.statusCode, changed.body).toBe(200);
    const valid = assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" });
    const dash = (path: string, authorization = valid) =>
      app.inject({
        url: "/api/v1/integrations/yourdash/" + path,
        headers: { authorization, "x-viewer-sub": "ys-test-admin" },
      });
    const result = await dash("tickets?q=DashAudit");
    expect(result.statusCode, result.body).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    const normalSearch = await ben.request("GET", "/api/v1/search?q=DashAudit");
    expect(result.json().total).toEqual(normalSearch.json().total);
    expect(
      result.json().items.map(({ timeline, ...item }: { timeline?: unknown; [key: string]: unknown }) => item),
    ).toEqual(normalSearch.json().items);
    expect(result.json().items.map((item: { key: string }) => item.key)).toContain(visible.key);
    const visibleListItem = result.json().items.find((item: { key: string }) => item.key === visible.key);
    expect(visibleListItem.timeline).toMatchObject({
      statusName: expect.any(String),
      startDate: "2026-12-01",
      endDate: "2026-12-12",
      observedStart: null,
      observedEnd: null,
      historyIncomplete: false,
    });
    const detail = await dash(`tickets/${visible.key}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toEqual((await ben.request("GET", `/api/v1/tickets/${visible.key}`)).json());
    expect(result.body).not.toContain(hidden.key);
    for (const suffix of ["history", "status-history"]) {
      const path = `tickets/${visible.key}/${suffix}`;
      const normal = await ben.request("GET", "/api/v1/" + path);
      const delegated = await dash(path);
      expect(delegated.statusCode, delegated.body).toBe(200);
      expect(delegated.json()).toEqual(normal.json());
      expect((await dash(`tickets/${hidden.key}/${suffix}`)).statusCode).toBe(404);
      const masked = await dash(`tickets/${titleOnly.key}/${suffix}`);
      expect(masked.statusCode).toBe(403);
      expect(masked.json()).toMatchObject({ code: "ticket_title_only" });
      expect(masked.json()).not.toHaveProperty("items");
    }
    const activity = await dash("activity-tickets?q=DashAudit&limit=20&offset=0");
    expect(activity.statusCode, activity.body).toBe(200);
    expect(activity.headers["cache-control"]).toBe("no-store");
    expect(activity.json().total).toBe(normalSearch.json().total);
    const projected = activity.json().items.find((item: { key: string }) => item.key === visible.key);
    const normalTicket = detail.json();
    expect(projected.detail).toEqual({
      key: normalTicket.key,
      title: normalTicket.title,
      typeId: normalTicket.typeId,
      statusId: normalTicket.statusId,
      startDate: normalTicket.startDate,
      endDate: normalTicket.endDate,
      outcome: normalTicket.outcome,
      cancelReason: Boolean(normalTicket.cancelReason),
      updatedAt: normalTicket.updatedAt,
      historyIncomplete: false,
      people: { assignees: normalTicket.people.assignees.map(({ id }: { id: string }) => ({ id })) },
    });
    const normalJournal = (await ben.request("GET", `/api/v1/tickets/${visible.key}/history`)).json();
    expect(projected.history.items).toEqual(
      normalJournal.items.map((entry: { id: number; at: string; field: string; to: null | { raw: unknown } }) => ({
        id: entry.id,
        at: entry.at,
        field: entry.field,
        ...(entry.field === "people.assignees" ? { to: entry.to === null ? null : { raw: entry.to.raw } } : {}),
      })),
    );
    const normalStatus = (await ben.request("GET", `/api/v1/tickets/${visible.key}/status-history`)).json();
    expect(projected.status).toEqual({ items: normalStatus.items });
    const allActivity = await dash("activity-tickets?q=&limit=20&offset=0");
    expect(allActivity.json().items.find((item: { key: string }) => item.key === titleOnly.key)).toEqual({
      key: titleOnly.key,
      titleOnly: true,
    });
    expect(activity.body).not.toContain(hidden.key);
    expect(projected.detail).not.toHaveProperty("description");
    expect(projected.detail).not.toHaveProperty("values");
    expect((await dash("activity-tickets?q=&limit=1&offset=1")).json().items).toHaveLength(1);
    expect((await dash("activity-tickets?q=DashAudit&limit=21")).statusCode).toBe(400);
    expect((await dash("activity-tickets?q=DashAudit", assertion({ sub: "ys-test-ben" }))).statusCode).toBe(401);
    expect((await dash("tickets?q=DashAudit", assertion({ sub: "ys-test-ben" }))).statusCode).toBe(401);
    expect((await app.inject({ url: endpoint, headers: { authorization: valid } })).statusCode).toBe(401);
    app.db.prepare("UPDATE users SET deactivated_at = 1 WHERE yourspace_subject = ?").run("ys-test-ben");
    expect((await dash("tickets?q=DashAudit")).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});
