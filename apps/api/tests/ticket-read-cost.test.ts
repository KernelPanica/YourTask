import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, seedFieldValues, signIn } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

test("child response reuses projected parent access and skips shared-team reads only for an empty leaf", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  async function create(title: string, parentKey?: string) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        title,
        typeId: "type-task",
        spaceId: "space-production",
        ...(parentKey ? { parentKey } : {}),
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Ticket;
  }
  const parent = await create("Parent");
  const prepare = vi.spyOn(app.db, "prepare");
  const child = await create("Child", parent.key);
  expect(child.numbers).toEqual([{ number: "1.1", parentKey: parent.key }]);
  expect(child.relations.parents).toEqual([expect.objectContaining({ available: true, key: parent.key })]);
  expect(child.values.involvedTeams).toEqual([]);
  // Final projection previously selected keys separately after evaluating parent ACL,
  // then evaluated the same ACL again while projecting parent relationships.
  expect(prepare.mock.calls.filter(([sql]) => sql.startsWith("SELECT id, key FROM tickets WHERE id IN"))).toHaveLength(
    0,
  );
  prepare.mockClear();
  const read = await admin.request("GET", `/api/v1/tickets/${child.key}`);
  expect(read.statusCode, read.body).toBe(200);
  expect(prepare.mock.calls.filter(([sql]) => sql === "SELECT field_values FROM tickets WHERE id = ?")).toHaveLength(0);
  expect(prepare.mock.calls.filter(([sql]) => sql.includes("FROM access_grants g JOIN access_profiles"))).toHaveLength(
    1,
  );

  const team = (await app.db.prepare("SELECT id FROM feature_teams ORDER BY id LIMIT 1").get()) as { id: string };
  await seedFieldValues(app, child.id, { involvedTeams: [team.id] });
  const manual = (await admin.request("GET", `/api/v1/tickets/${child.key}`)).json() as Ticket;
  expect(manual.values.involvedTeams).toEqual([team.id]);
  await seedFieldValues(app, child.id, { team: team.id });
  const projected = (await admin.request("GET", `/api/v1/tickets/${parent.key}`)).json() as Ticket;
  expect(projected.values.involvedTeams).toEqual([team.id]);
});
