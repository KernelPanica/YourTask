import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { SpaceLifecycleInventory, SpaceLifecyclePlan, Ticket } from "@yourtask/contracts";
import { createPostgresTestApp } from "./postgres-fixture.js";
import { testConfig } from "../src/config.js";
import { csrf, signIn, type Client } from "./helpers.js";
const url = process.env.TEST_POSTGRES_URL;
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  if (!url) return;
  app = await createPostgresTestApp(url, { config: testConfig(), webRoot: "/nonexistent" });
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});
const post = async (path: string, payload: unknown) => admin.request("POST", path, payload, await csrf(admin));
async function fixture(kind: "web" | "yourwiki") {
  const source = (await post("/api/v1/spaces", { name: "Synthetic retained source" })).json();
  const target = (await post("/api/v1/spaces", { name: "Synthetic survivor" })).json();
  const make = async (spaceId: string) => {
    const response = await post("/api/v1/tickets", { spaceId, typeId: "type-task", title: "Synthetic link owner" });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Ticket>();
  };
  const duplicate = await make(source.id),
    master = await make(target.id);
  const merged = await post("/api/v1/consolidation/preview", {
    selection: { keys: [master.key, duplicate.key], includeDescendants: false },
    action: {
      kind: "merge",
      groups: [{ masterKey: master.key, duplicateKeys: [duplicate.key] }],
      preserveAllSourceContent: true,
    },
  });
  expect(merged.statusCode, merged.body).toBe(200);
  expect((await post(`/api/v1/consolidation/${merged.json().id}/confirm`, {})).statusCode).toBe(200);
  // Valid registered legacy reference, not remote content and never fetched.
  await app.db
    .prepare(
      "INSERT INTO ticket_web_links(id,ticket_id,kind,url,document_id,position,created_at) VALUES('race-reference',?,?,?,?,0,1)",
    )
    .run(duplicate.id, kind, "https://synthetic.invalid/reference", kind === "yourwiki" ? "synthetic-document" : null);
  const inventory = (
    await admin.request("GET", `/api/v1/spaces/${source.id}/lifecycle`)
  ).json<SpaceLifecycleInventory>();
  const reviewed = await post(`/api/v1/spaces/${source.id}/lifecycle/preview`, {
    kind: "delete",
    reason: "Synthetic lock-order test",
    acknowledgeExternalReferences: true,
    dispositions: Object.fromEntries(inventory.dependencies.map((d) => [d.kind, "retain_inactive"])),
  });
  expect(reviewed.statusCode, reviewed.body).toBe(200);
  return { source, master, plan: reviewed.json<SpaceLifecyclePlan>() };
}

for (const kind of ["web", "yourwiki"] as const)
  for (const winner of ["deletion", "link"] as const) {
    test.skipIf(!url)(
      `registered ${kind} reference vs reviewed source deletion: ${winner} lock wins`,
      async () => {
        const { source, master, plan } = await fixture(kind);
        const headers = await csrf(admin);
        const confirm = () =>
          admin.request(
            "POST",
            `/api/v1/space-lifecycle-plans/${plan.id}/confirm`,
            { name: plan.expectedName, count: plan.expectedCount },
            headers,
          );
        const unlink = () => admin.request("DELETE", "/api/v1/web-links/race-reference", undefined, headers);
        const locked = Promise.withResolvers<void>(),
          release = Promise.withResolvers<void>();
        const prepare = app.db.prepare.bind(app.db);
        let intercepted = false;
        const spy = vi.spyOn(app.db, "prepare").mockImplementation((sql) => {
          const statement = prepare(sql);
          const target =
            winner === "deletion"
              ? sql === "SELECT id FROM spaces WHERE id=? FOR UPDATE"
              : sql.includes("FOR SHARE OF s");
          if (!target || intercepted) return statement;
          intercepted = true;
          return {
            ...statement,
            get: async (...params: unknown[]) => {
              const value = await statement.get(...params);
              // Keep the genuine transaction and acquired PostgreSQL row lock open.
              locked.resolve();
              await release.promise;
              return value;
            },
          };
        });
        const before = (await app.db
          .prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=? AND field='webLinks'")
          .get(master.id)) as { n: number };
        const first = (winner === "deletion" ? confirm : unlink)();
        let second: ReturnType<typeof confirm> | undefined;
        try {
          await locked.promise;
          second = (winner === "deletion" ? unlink : confirm)();
          const pattern = winner === "deletion" ? "%FOR SHARE OF s%" : "%spaces WHERE id=%FOR UPDATE%";
          await expect
            .poll(
              async () => {
                const row = (await app.db
                  .prepare(
                    "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE ?",
                  )
                  .get(pattern)) as { n: number };
                return Number(row.n);
              },
              { timeout: 5000, interval: 20 },
            )
            .toBeGreaterThan(0);
        } finally {
          release.resolve();
        }
        const [firstResult, secondResult] = await Promise.all([first, second!]);
        spy.mockRestore();
        const deleted = winner === "deletion" ? firstResult : secondResult;
        const changed = winner === "link" ? firstResult : secondResult;
        expect(deleted.statusCode, deleted.body).toBe(winner === "deletion" ? 200 : 409);
        expect(changed.statusCode, changed.body).toBe(winner === "link" ? 200 : 404);
        const link = await app.db.prepare("SELECT id FROM ticket_web_links WHERE id='race-reference'").get();
        expect(!!link).toBe(winner === "deletion");
        const inventory = (
          await admin.request("GET", `/api/v1/spaces/${source.id}/lifecycle`)
        ).json<SpaceLifecycleInventory>();
        expect(inventory.state).toBe(winner === "deletion" ? "deleted" : "active");
        const history = (await app.db
          .prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=? AND field='webLinks'")
          .get(master.id)) as { n: number };
        expect(history.n).toBe(before.n + (winner === "link" ? 1 : 0));
        const state = await app.db.prepare("SELECT state FROM space_lifecycle_plans WHERE id=?").get(plan.id);
        expect(state).toEqual({ state: winner === "deletion" ? "applied" : "planned" });
      },
      30_000,
    );
  }
