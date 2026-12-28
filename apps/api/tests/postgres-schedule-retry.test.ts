import { expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ScheduledRuleInput, Ticket } from "@yourtask/contracts";
import { createPostgresTestScope } from "./postgres-fixture.js";
import { testConfig } from "../src/config.js";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import { scheduledAutomationService } from "../src/automations/schedules.js";
import { csrf, signIn, type Client } from "./helpers.js";

const url = process.env.TEST_POSTGRES_URL;
const base = "/api/v1/spaces/space-production/scheduled-automations";
const lockSql = "UPDATE automation_schedules SET version=version WHERE id=? AND version=? AND enabled=1";

test.skipIf(!url)(
  "independent PostgreSQL apps retry one failed date transition once and retain the original failure",
  async () => {
    const scope = await createPostgresTestScope(url!);
    const apps: FastifyInstance[] = [];
    let connection: PostgresSliceDatabase | undefined;
    const release = Promise.withResolvers<void>();
    const pending: Promise<unknown>[] = [];
    try {
      const observer = new PostgresSliceDatabase(scope.databaseUrl);
      connection = observer;
      const firstApp = await scope.createApp({ config: testConfig(), webRoot: "/nonexistent" });
      apps.push(firstApp);
      const secondApp = await scope.createApp({ config: testConfig(), webRoot: "/nonexistent" });
      apps.push(secondApp);
      expect(firstApp.db).not.toBe(secondApp.db);
      const admin = (await signIn(firstApp, { login: "admin" })).user;
      const secondAdmin = (await signIn(secondApp, { login: "admin" })).user;
      const post = async (client: Client, path: string, body?: unknown, method = "POST") =>
        client.request(method, path, body, await csrf(client));
      const now = Date.now();
      const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
      const created = await post(admin, "/api/v1/tickets", {
        spaceId: "space-production",
        typeId: "type-absence",
        title: "Synthetic PostgreSQL retry race",
        startDate: daysAgo(2),
        endDate: daysAgo(1),
      });
      expect(created.statusCode, created.body).toBe(201);
      const card = created.json<Ticket>();
      await firstApp.db
        .prepare("UPDATE scheme_statuses SET requirements=? WHERE id=?")
        .run(JSON.stringify([{ kind: "field", fieldKey: "absence_reason" }]), "status-absence-done");
      const config: ScheduledRuleInput = {
        name: "Synthetic PostgreSQL completion",
        enabled: false,
        query: `key = "${card.key}"`,
        schedule: { kind: "date_field", timezone: "UTC", hour: 0, minute: 0, dateField: "endDate", offsetDays: 1 },
        action: { kind: "transition", statusId: "status-absence-done", outcome: "done" },
      };
      const rule = await post(admin, base, config);
      expect(rule.statusCode, rule.body).toBe(201);
      const id = rule.json().id as string;
      const enabled = await post(admin, `${base}/${id}`, { ...config, version: 1, enabled: true }, "PUT");
      expect(enabled.statusCode, enabled.body).toBe(200);
      await scheduledAutomationService(firstApp.db, "AOS").tick(Date.now());
      const failure = (await observer.prepare("SELECT * FROM automation_schedule_runs WHERE rule_id=?").get(id)) as {
        id: string;
      };
      expect(failure).toMatchObject({ result: "failed", detail: "transition_blocked" });
      const corrected = await post(
        admin,
        `/api/v1/tickets/${card.key}`,
        {
          version: card.version,
          values: { absence_reason: "Corrected prerequisite" },
        },
        "PATCH",
      );
      expect(corrected.statusCode, corrected.body).toBe(200);
      const historyBefore = (await observer
        .prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=? AND field='status'")
        .get(card.id)) as { n: number };
      const firstHeaders = await csrf(admin);
      const secondHeaders = await csrf(secondAdmin);
      let firstPid = 0,
        secondPid = 0,
        held = false;
      const firstPrepare = firstApp.db.prepare.bind(firstApp.db);
      vi.spyOn(firstApp.db, "prepare").mockImplementation((sql) => {
        const statement = firstPrepare(sql);
        if (sql !== lockSql) return statement;
        return {
          ...statement,
          run: async (...args: unknown[]) => {
            const result = await statement.run(...args);
            firstPid = ((await firstPrepare("SELECT pg_backend_pid() AS pid").get()) as { pid: number }).pid;
            held = true;
            await release.promise;
            return result;
          },
        };
      });
      const secondPrepare = secondApp.db.prepare.bind(secondApp.db);
      vi.spyOn(secondApp.db, "prepare").mockImplementation((sql) => {
        const statement = secondPrepare(sql);
        if (sql !== lockSql) return statement;
        return {
          ...statement,
          run: async (...args: unknown[]) => {
            secondPid = ((await secondPrepare("SELECT pg_backend_pid() AS pid").get()) as { pid: number }).pid;
            return statement.run(...args);
          },
        };
      });
      const first = admin.request("POST", `${base}/${id}/run`, undefined, firstHeaders);
      pending.push(first);
      await expect.poll(() => held, { timeout: 5000 }).toBe(true);
      const second = secondAdmin.request("POST", `${base}/${id}/run`, undefined, secondHeaders);
      pending.push(second);
      try {
        await expect
          .poll(
            async () => {
              if (!secondPid) return 0;
              const row = (await observer
                .prepare(
                  "SELECT count(*) AS n FROM pg_stat_activity WHERE pid=? AND wait_event_type='Lock' AND ?=ANY(pg_blocking_pids(pid))",
                )
                .get(secondPid, firstPid)) as { n: number };
              return Number(row.n);
            },
            { timeout: 5000, interval: 20 },
          )
          .toBe(1);
        expect(secondPid).not.toBe(firstPid);
      } finally {
        release.resolve();
      }
      const responses = await Promise.all([first, second]);
      for (const response of responses) expect(response.statusCode, response.body).toBe(200);
      expect(responses.map((response) => response.json().applied).sort()).toEqual([0, 1]);
      expect(await observer.prepare("SELECT status_id,version FROM tickets WHERE id=?").get(card.id)).toEqual({
        status_id: "status-absence-done",
        version: card.version + 2,
      });
      expect(
        await observer
          .prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=? AND field='status'")
          .get(card.id),
      ).toEqual({ n: Number(historyBefore.n) + 1 });
      expect(
        await observer.prepare("SELECT * FROM automation_schedule_failed_runs WHERE id=?").get(failure.id),
      ).toEqual(failure);
      expect(await observer.prepare("SELECT result FROM automation_schedule_runs WHERE rule_id=?").all(id)).toEqual([
        { result: "applied" },
      ]);
      const journal = await admin.request("GET", `${base}/${id}/runs`);
      expect(journal.statusCode, journal.body).toBe(200);
      expect(journal.json().items.map((run: { result: string }) => run.result)).toEqual(["applied", "failed"]);
      expect(journal.json().items[1]).toMatchObject({ id: failure.id, detail: "transition_blocked" });
      expect((await post(secondAdmin, `${base}/${id}/run`)).json().applied).toBe(0);
    } finally {
      release.resolve();
      await Promise.allSettled(pending);
      vi.restoreAllMocks();
      try {
        await Promise.all(apps.map((app) => app.close()));
      } finally {
        try {
          await connection?.close();
        } finally {
          await scope.close();
        }
      }
    }
  },
  30_000,
);
