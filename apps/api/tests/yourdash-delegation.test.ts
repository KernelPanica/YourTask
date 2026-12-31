import { delegatedReportExport } from "../src/auth/delegation.js";
import { AsyncResource } from "node:async_hooks";
import { activityReport, readActivityReport } from "@yourworkspace/client/activity-report";
import { insertLoadTickets } from "./load-tickets.js";
import { grantManagement } from "./role-fixtures.js";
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

test("Dash approvals are signed, scoped to a viewer and specific to report read or export", () => {
  const read = { aud: "urn:yourtask:yourdash:work", scope: "work:read", report_export: true };
  const subject = "linked-dash-viewer";
  expect(delegatedReportExport(assertion(read), signer.publicKey, subject, false)).toBe(true);
  expect(delegatedReportExport(assertion(read), signer.publicKey, subject, true)).toBe(false);
  expect(delegatedReportExport(assertion(read), signer.publicKey, "other", false)).toBe(false);
  expect(delegatedReportExport(assertion({ ...read, report_export: false }), signer.publicKey, subject, false)).toBe(
    false,
  );
  expect(
    delegatedReportExport(
      assertion({ ...read, aud: "urn:yourtask:yourdash:work-write", scope: "work:write" }),
      signer.publicKey,
      subject,
      true,
    ),
  ).toBe(true);
});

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
    await app.db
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
        {
          id: "dash-viewer",
          subject: "linked-dash-viewer",
          name: "Viewer",
          wipLimit: null,
          teams: [],
          guilds: [],
          membership: expect.objectContaining({ coverageFrom: expect.any(String), intervals: [] }),
        },
      ],
    });

    await app.db.prepare("UPDATE users SET deactivated_at = 1 WHERE id = 'dash-viewer'").run();
    expect((await request(assertion())).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test("Core membership in delegated responses follows only the configured space ID and current personal grants", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey, coreSpaceId: "space-core" });
  try {
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: ben } = await signIn(app, { login: "ben" });
    const id = (await ben.request("GET", "/api/v1/me")).json().user.id;
    // Seed fixtures include personal test roles. Start with only ambient access for both users.
    await app.db
      .prepare(
        "DELETE FROM access_grants WHERE space_id='space-core' AND subject_kind='person' AND subject_id IN (SELECT id FROM users WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben'))",
      )
      .run();
    const projected = async (sub: string) => {
      const result = await app.inject({ url: endpoint, headers: { authorization: assertion({ sub }) } });
      expect(result.statusCode, result.body).toBe(200);
      return result.json().items.find((row: { subject: string }) => row.subject === sub)?.coreMembership;
    };
    expect(await projected("ys-test-admin")).toMatchObject({ spaceId: "space-core", current: false });
    await grantManagement(admin, id, "profile-team-pm", "space-core");
    expect(await projected("ys-test-ben")).toMatchObject({ spaceId: "space-core", current: true });
    await app.db.prepare("UPDATE spaces SET name='Renamed project' WHERE id='space-core'").run();
    expect(await projected("ys-test-ben")).toEqual({
      spaceId: "space-core",
      spaceName: "Renamed project",
      current: true,
    });
  } finally {
    await app.close();
  }
});

test("YourDash work delegation reuses viewer ACL for search and history", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    await app.db
      .prepare("UPDATE users SET is_test = 0 WHERE yourspace_subject IN ('ys-test-admin', 'ys-test-ben')")
      .run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: ben } = await signIn(app, { login: "ben" });
    // This fixture switches out of the test partition after boot. Its imported test-only grants stay isolated.
    const id = (await ben.request("GET", "/api/v1/me")).json().user.id;
    await grantManagement(admin, id, "profile-team-pm", "space-core");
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
    expect(result.json().canExportReport).toBe(false);
    const permitted = await dash(
      "tickets?q=DashAudit",
      assertion({ sub: "ys-test-admin", aud: "urn:yourtask:yourdash:work", scope: "work:read" }),
    );
    expect(permitted.json().canExportReport).toBe(true);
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
      dimensions: { countsLoad: expect.any(Boolean) },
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
    await app.db.prepare("UPDATE users SET deactivated_at = 1 WHERE yourspace_subject = ?").run("ys-test-ben");
    expect((await dash("tickets?q=DashAudit")).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test("activity reads one bounded ACL snapshot, excludes hidden aliases and refreshes grants on each page", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    const db = app.db;
    await db.prepare("UPDATE users SET is_test = 0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const { user: admin } = await signIn(app, { login: "admin" });
    const { user: ben } = await signIn(app, { login: "ben" });
    const id = (await ben.request("GET", "/api/v1/me")).json().user.id;
    const grant = await grantManagement(admin, id, "profile-team-pm", "space-core");
    const headers = await csrf(admin);
    const typeRes = await admin.request(
      "POST",
      "/api/v1/ticket-types",
      { name: "Check projection", key: "projection", color: "#123456", icon: "flag" },
      headers,
    );
    expect(typeRes.statusCode, typeRes.body).toBe(201);
    const type = typeRes.json();
    expect(type.activityCategory).toBe("task");
    const create = async (i: number, spaceId = "space-core") => {
      const res = await admin.request(
        "POST",
        "/api/v1/tickets",
        { typeId: type.id, title: "DashProjection" + i, spaceId },
        headers,
      );
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Ticket>();
    };
    const target = await create(1);
    const hidden = await create(2, "space-direction");
    for (let i = 3; i <= 21; i++) await create(i);
    await db
      .prepare("INSERT INTO ticket_redirects(source_id,target_id,created_by,created_at) VALUES(?,?,?,?)")
      .run(hidden.id, target.id, id, Date.now());
    await db
      .prepare(
        "INSERT INTO field_masks(field_id,profile_id) VALUES('field-team','profile-team-pm') ON CONFLICT DO NOTHING",
      )
      .run();
    for (const [ticketId, field] of [
      [hidden.id, "private.source"],
      [target.id, "values.team"],
      [target.id, "public.marker"],
    ]) {
      await db
        .prepare("INSERT INTO ticket_history(ticket_id,at,source,field) VALUES(?,?,'system',?)")
        .run(ticketId, Date.now() - 1, field);
    }
    const query = (limit: number, compact = false) =>
      app.inject({
        url: "/api/v1/integrations/yourdash/activity-tickets?q=&limit=" + limit,
        headers: {
          authorization: assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" }),
          ...(compact ? { "x-yourworkspace-activity": "2" } : {}),
        },
      });
    let count = 0;
    const original = db.prepare.bind(db);
    db.prepare = (text: string) => {
      count++;
      return original(text);
    };
    const one = await query(1);
    expect(one.statusCode, one.body).toBe(200);
    const cost = count;
    count = 0;
    const legacy = await query(20);
    const pageCost = count;
    db.prepare = original;
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.json().items).toHaveLength(20);
    expect(pageCost).toBeLessThanOrEqual(cost + 3);
    expect(pageCost).toBeLessThan(35);
    expect(legacy.body).not.toContain("private.source");
    expect(legacy.body).not.toContain("values.team");
    expect(legacy.body).toContain("public.marker");
    expect(legacy.json().items.map((item: { key: string }) => item.key)).not.toContain(hidden.key);
    const compact = await query(20, true);
    expect(compact.statusCode, compact.body).toBe(200);
    expect(compact.json()).toMatchObject({ total: 20, contractVersion: 2, maxPageSize: 100 });
    expect((await query(100, true)).json().items).toHaveLength(20);
    expect((await query(101, true)).statusCode).toBe(400);
    expect((await query(21)).statusCode).toBe(400);
    expect(compact.json().items[0].activity.category).toBe("task");
    expect(compact.body).not.toContain("public.marker");
    expect(compact.body).not.toContain("actorName");
    const statuses = await app.inject({
      url: "/api/v1/integrations/yourdash/activity-tickets?view=status&q=DashProjection&limit=500&offset=0",
      headers: {
        authorization: assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" }),
      },
    });
    expect(statuses.statusCode, statuses.body).toBe(200);
    const snapshot = statuses.json();
    expect(snapshot).toMatchObject({ view: "status", total: 20, complexityFields: expect.any(Array) });
    expect(new Date(snapshot.asOf).toISOString()).toBe(snapshot.asOf);
    expect(snapshot.items).toEqual(
      legacy
        .json()
        .items.map(({ key, titleOnly, status }: { key: string; titleOnly: boolean; status: { items: object[] } }) =>
          titleOnly
            ? { key, titleOnly }
            : {
                key,
                titleOnly,
                status: {
                  ...status,
                  items: status.items.map((item) => ({
                    ...item,
                    waiting: expect.any(Boolean),
                    countsLoad: expect.any(Boolean),
                  })),
                  wipIncluded: true,
                  reportIncluded: true,
                  asOf: snapshot.asOf,
                  sizeValues: {},
                  closureSizeValues: {},
                },
              },
        ),
    );
    expect(statuses.body).not.toContain("public.marker");
    expect(statuses.body).not.toContain("detail");
    expect(statuses.json().items.map((item: { key: string }) => item.key)).not.toContain(hidden.key);
    const update = await admin.request(
      "PATCH",
      "/api/v1/ticket-types/" + type.id,
      { activityCategory: "bug" },
      headers,
    );
    expect(update.statusCode, update.body).toBe(200);
    expect((await query(20, true)).json().items[0].activity.category).toBe("bug");
    expect(
      (await admin.request("PATCH", "/api/v1/ticket-types/" + type.id, { activityCategory: "absence" }, headers))
        .statusCode,
    ).toBe(400);
    expect(
      (await admin.request("PATCH", "/api/v1/ticket-types/type-absence", { activityCategory: "task" }, headers))
        .statusCode,
    ).toBe(400);
    await db.prepare("DELETE FROM access_grants WHERE id=?").run(grant);
    expect((await query(20, true)).json()).toEqual({ contractVersion: 2, maxPageSize: 100, total: 0, items: [] });
  } finally {
    await app.close();
  }
}, 30000);

test("a single authorized activity report keeps one snapshot across chunks, including a concurrent edit", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  const db = app.db;
  const prepare = db.prepare.bind(db);
  try {
    await db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const admin = (await signIn(app, { login: "admin" })).user;
    const ben = (await signIn(app, { login: "ben" })).user;
    const viewer = (await ben.request("GET", "/api/v1/me")).json().user.id;
    const grant = await grantManagement(admin, viewer, "profile-team-pm", "space-core");
    const status = (await db
      .prepare(
        "SELECT s.id FROM scheme_statuses s JOIN status_schemes sc ON sc.id=s.scheme_id WHERE sc.type_id='type-story' AND sc.space_id IS NULL ORDER BY s.position LIMIT 1",
      )
      .get()) as { id: string };
    await insertLoadTickets(db, "space-core", 506, () => ({
      statusId: status.id,
      title: "Initial",
      fields: {},
      assignee: viewer,
    }));
    await insertLoadTickets(db, "space-direction", 1, () => ({
      statusId: status.id,
      title: "Not in scope",
      fields: {},
    }));
    const query = (authorization: string) =>
      app.inject({ url: "/api/v1/integrations/yourdash/" + activityReport.path, headers: { authorization } });
    const authorized = () =>
      assertion({ sub: "ys-test-ben", aud: activityReport.audience, scope: activityReport.scope });
    for (const partial of [
      assertion({ sub: "ys-test-ben" }),
      assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" }),
      assertion({ sub: "ys-test-ben", aud: activityReport.audience, scope: "work:read" }),
    ])
      expect((await query(partial)).statusCode).toBe(401);

    const read = async () => {
      const res = await query(authorized());
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).not.toContain("Not in scope");
      const titles: string[] = [];
      const keys = new Set<string>();
      const total = await readActivityReport(
        new Response(res.body, { headers: { "content-type": String(res.headers["content-type"]) } }),
        {
          people: (rows) => expect(rows.length).toBeGreaterThan(0),
          tickets: (rows) => {
            for (const row of rows) {
              const entry = row as { key: string; activity: { title: string } };
              keys.add(entry.key);
              titles.push(entry.activity.title);
            }
          },
        },
      );
      expect(total).toBe(keys.size);
      return titles;
    };
    // Capture the outside context so that this update uses a separate PostgreSQL connection.
    const edit = AsyncResource.bind(async () => {
      await prepare("UPDATE tickets SET title='Edited' WHERE space_id='space-core'").run();
    });
    let batches = 0;
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (sql.includes("tt.activity_category")) {
        const all = statement.all.bind(statement);
        statement.all = async (...args) => {
          const rows = await all(...args);
          if (++batches === 1 && db.dialect === "postgres") await edit();
          return rows;
        };
      }
      return statement;
    };
    const tooMany = await app.inject({
      url: "/api/v1/integrations/yourdash/activity-tickets?view=status&limit=500",
      headers: {
        authorization: assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" }),
      },
    });
    expect(tooMany.statusCode).toBe(400);
    expect(await read()).toEqual(Array(506).fill("Initial"));
    expect(batches).toBeGreaterThan(5);
    db.prepare = prepare;
    if (db.dialect !== "postgres") await edit();
    expect(await read()).toEqual(Array(506).fill("Edited"));
    await db.prepare("DELETE FROM access_grants WHERE id=?").run(grant);
    expect(await read()).toEqual([]);
    await db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(viewer);
    expect((await query(authorized())).statusCode).toBe(403);
  } finally {
    db.prepare = prepare;
    await app.close();
  }
}, 30000);

test("Dash date writes require a distinct scope, preserve Task ACL, history and optimistic concurrency", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const admin = (await signIn(app, { login: "admin" })).user;
    const ben = (await signIn(app, { login: "ben" })).user;
    const id = (await ben.request("GET", "/api/v1/me")).json().user.id;
    await grantManagement(admin, id, "profile-team-pm", "space-core");
    const create = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Dash dates", spaceId: "space-core", typeId: "type-task" },
      await csrf(admin),
    );
    expect(create.statusCode, create.body).toBe(201);
    const ticket = create.json<Ticket>();
    const write = assertion({ sub: "ys-test-admin", aud: "urn:yourtask:yourdash:work-write", scope: "work:write" });
    const read = assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work", scope: "work:read" });
    const payload = { version: ticket.version, startDate: "2026-12-28", endDate: "2027-01-06" };
    const change = (authorization = write, body = payload) =>
      app.inject({
        method: "PATCH",
        url: `/api/v1/integrations/yourdash/tickets/${ticket.key}/dates`,
        headers: { authorization },
        payload: body,
      });
    expect((await change(read)).statusCode).toBe(401);
    expect(
      (await change(assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work-write", scope: "work:write" })))
        .statusCode,
    ).toBe(403);
    const changed = await change();
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({
      startDate: payload.startDate,
      endDate: payload.endDate,
      version: ticket.version + 1,
    });
    expect((await change()).statusCode).toBe(409);
    const detail = await ben.request("GET", `/api/v1/tickets/${ticket.key}`);
    expect(detail.json()).toMatchObject({ startDate: payload.startDate, endDate: payload.endDate });
    const history = await admin.request("GET", `/api/v1/tickets/${ticket.key}/history`);
    expect(
      history
        .json()
        .items.some((entry: { field: string }) => entry.field === "startDate" || entry.field === "start_date"),
    ).toBe(true);
    const command = (payload: Record<string, unknown>, authorization = write) =>
      app.inject({
        method: "POST",
        url: "/api/v1/integrations/yourdash/commands",
        headers: { authorization },
        payload,
      });
    const creating = { action: "create", spaceId: "space-core", typeId: "type-task", title: "Created from Dash" };
    expect((await command(creating, read)).statusCode).toBe(401);
    const created = await command(creating);
    expect(created.statusCode, created.body).toBe(200);
    const parent = created.json<Ticket>();
    const attached = await command({ action: "parent", key: ticket.key, parentKey: parent.key });
    expect(attached.statusCode, attached.body).toBe(200);
    const cycle = await command({ action: "parent", key: parent.key, parentKey: ticket.key });
    expect(cycle.statusCode).toBe(422);
    const current = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json<Ticket>();
    const assigned = await command({ action: "assign", key: ticket.key, version: current.version, assigneeIds: [id] });
    expect(assigned.statusCode, assigned.body).toBe(200);
    expect(assigned.json().people.assignees.map((person: { id: string }) => person.id)).toContain(id);
    const sibling = await command({ ...creating, title: "Sibling", parentKey: parent.key });
    expect(sibling.statusCode, sibling.body).toBe(200);
    const ordered = await command({
      action: "order",
      key: ticket.key,
      parentKey: parent.key,
      beforeKey: sibling.json().key,
    });
    expect(ordered.statusCode, ordered.body).toBe(200);
    const parentView = (await admin.request("GET", `/api/v1/tickets/${parent.key}`)).json<Ticket>();
    expect(parentView.relations.children.map((child) => (child.available ? child.key : null))).toEqual([
      ticket.key,
      sibling.json().key,
    ]);
    expect((await command({ action: "order", key: ticket.key, parentKey: null, beforeKey: null })).statusCode).toBe(
      400,
    );
    const unparented = await command({ action: "parent-remove", key: ticket.key, parentKey: parent.key });
    expect(unparented.statusCode, unparented.body).toBe(200);
    expect(unparented.json().relations.parents).toEqual([]);
    const dependency = await command({ action: "dependency", key: ticket.key, targetKey: sibling.json().key });
    expect(dependency.statusCode, dependency.body).toBe(200);
    const link = dependency.json<Ticket>().relations.links.find((link) => link.typeKey === "blocks");
    expect(link?.ticket.available ? link.ticket.key : undefined).toBe(sibling.json().key);
    const loop = await command({ action: "dependency", key: sibling.json().key, targetKey: ticket.key });
    expect(loop.statusCode, loop.body).toBe(422);
    expect((await command({ action: "dependency", key: ticket.key, targetKey: ticket.key })).statusCode).toBe(400);
    const writeBen = assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work-write", scope: "work:write" });
    expect([403, 404]).toContain(
      (await command({ action: "parent-remove", key: sibling.json().key, parentKey: parent.key }, writeBen)).statusCode,
    );
    expect((await command({ action: "dependency-remove", key: parent.key, linkId: link!.id })).statusCode).toBe(404);
    const removed = await command({ action: "dependency-remove", key: ticket.key, linkId: link!.id });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().relations.links).toEqual([]);
    const newParent = await command({ ...creating, title: "Created parent from Dash", childKey: parent.key });
    expect(newParent.statusCode, newParent.body).toBe(200);
    const noBypass = await command({ ...creating, statusId: "done" });
    expect(noBypass.statusCode).toBe(200);
    expect(noBypass.json().statusId).toBe(ticket.statusId);
    await app.db.prepare("UPDATE users SET deactivated_at=1 WHERE yourspace_subject='ys-test-admin'").run();
    expect([403, 404]).toContain((await change(write, { ...payload, version: changed.json().version })).statusCode);
  } finally {
    await app.close();
  }
});

test("Dash delegates editable card fields, checklist and file revisions with the normal Task access rules", async () => {
  const app = await createTestApp({ yourDashDelegationPublicKey: publicKey });
  try {
    await app.db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')").run();
    const admin = (await signIn(app, { login: "admin" })).user;
    const reply = await admin.request(
      "POST",
      "/api/v1/tickets",
      { title: "Dash checklist", typeId: "type-task", spaceId: "space-core" },
      await csrf(admin),
    );
    expect(reply.statusCode, reply.body).toBe(201);
    const { key, version } = reply.json<Ticket>();
    const base = "/api/v1/integrations/yourdash";
    const write = assertion({ sub: "ys-test-admin", aud: "urn:yourtask:yourdash:work-write", scope: "work:write" });
    const read = assertion({ sub: "ys-test-admin", aud: "urn:yourtask:yourdash:work", scope: "work:read" });
    const denied = assertion({ sub: "ys-test-ben", aud: "urn:yourtask:yourdash:work-write", scope: "work:write" });
    const post = (path: string, payload: Record<string, unknown>, authorization = write) =>
      app.inject({ method: "POST", url: base + path, headers: { authorization }, payload });
    const get = (path: string) => app.inject({ method: "GET", url: base + path, headers: { authorization: read } });
    const patch = { description: "**Notes**", checklist: [{ text: "Confirmed", done: true }], tags: ["planned"] };
    const edit = { action: "card-edit", key, version, patch };
    expect((await post("/commands", edit, read)).statusCode).toBe(401);
    expect([403, 404]).toContain((await post("/commands", edit, denied)).statusCode);
    const changed = await post("/commands", edit);
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({ ...patch, version: version + 1 });
    expect((await post("/commands", edit)).statusCode).toBe(409);
    const participants = await get("/tickets/" + key + "/participants");
    expect(participants.statusCode, participants.body).toBe(200);
    expect(participants.json().items.length).toBeGreaterThan(0);
    expect(Object.keys(participants.json().items[0]).sort()).toEqual(["id", "name"]);
    const path = "/tickets/" + key + "/uploads";
    const input = { name: "document.txt", size: 5 };
    expect((await post(path, input, read)).statusCode).toBe(401);
    expect([403, 404]).toContain((await post(path, input, denied)).statusCode);
    async function upload(payload: Record<string, unknown>, text: string) {
      const result = await post(path, payload);
      expect(result.statusCode, result.body).toBe(201);
      const url = base + "/uploads/" + result.json().id + "?offset=0";
      const chunk = (authorization: string) =>
        app.inject({
          method: "PUT",
          url,
          headers: { authorization, "content-type": "application/octet-stream" },
          payload: Buffer.from(text),
        });
      expect((await chunk(read)).statusCode).toBe(401);
      const saved = await chunk(write);
      expect(saved.statusCode, saved.body).toBe(200);
      return saved.json().attachment;
    }
    const first = await upload(input, "first");
    const next = { ...input, replacesId: first.id, previousRevision: 1 };
    expect(await upload(next, "later")).toMatchObject({ id: first.id, revision: 2 });
    expect((await post(path, next)).statusCode).toBe(409);
    const versions = await get("/attachments/" + first.id + "/versions");
    expect(versions.statusCode, versions.body).toBe(200);
    expect(versions.json().items.map((v: { revision: number }) => v.revision)).toEqual([2, 1]);
    const card = await get("/tickets/" + key + "/card");
    expect(card.statusCode, card.body).toBe(200);
    expect(card.json()).toMatchObject({
      ...patch,
      relations: { parents: [], children: [] },
      attachments: [{ id: first.id, revision: 2, canReplace: true }],
    });
  } finally {
    await app.close();
  }
});
