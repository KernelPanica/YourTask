import { expect } from "vitest";
import { migrate, type Database } from "../src/db/index.js";
import { upgradeWorkflowBindings } from "../src/tickets/workflow-bindings-upgrade.js";

/** The boards-only release created its ledger at startup, before portable settings existed. */
export async function verifyBoardReleaseUpgrade(db: Database) {
  await db.exec("CREATE TABLE task_data_upgrades (id TEXT PRIMARY KEY)");
  await db.exec(
    "INSERT INTO task_data_upgrades (id) VALUES ('board-columns-v1'),('board-columns-v2'),('other-upgrade')",
  );
  const markers = () => db.prepare("SELECT id FROM task_data_upgrades ORDER BY id").all();
  const before = await markers();
  const permissions = async () => ({
    profiles: await db.prepare("SELECT * FROM access_profiles ORDER BY id").all(),
    grants: await db.prepare("SELECT * FROM access_grants ORDER BY id").all(),
  });
  const original = await permissions();
  expect(original.profiles.length).toBeGreaterThan(0);

  await migrate(db);
  await migrate(db);

  expect(await markers()).toEqual(before);
  expect(await db.prepare("SELECT id FROM task_planning_settings").all()).toEqual([]);
  expect(await db.prepare("SELECT progress_mode FROM tracked_products").all()).toEqual([]);
  expect(await permissions()).toEqual(original);

  // createApp performs the one-time binding import after storage migrations.
  await upgradeWorkflowBindings(db);
  const bindings = async () => ({
    types: await db.prepare("SELECT * FROM workflow_type_bindings ORDER BY type_id").all(),
    schemes: await db.prepare("SELECT * FROM workflow_scheme_bindings ORDER BY scheme_id").all(),
  });
  const first = await bindings();
  expect(first.types.length).toBeGreaterThan(0);
  expect(first.schemes.length).toBeGreaterThan(0);
  const story = (await db
    .prepare(
      "SELECT w.roles_json FROM workflow_scheme_bindings w JOIN status_schemes s ON s.id=w.scheme_id WHERE s.type_id='type-story' AND s.space_id IS NULL",
    )
    .get()) as { roles_json: string };
  expect(JSON.parse(story.roles_json)).toMatchObject({ review: expect.any(String), queue: expect.any(String) });
  await migrate(db);
  await upgradeWorkflowBindings(db);
  expect(await bindings()).toEqual(first);
  expect(await markers()).toEqual([...before, { id: "workflow-bindings-v1" }]);
  expect(await permissions()).toEqual(original);
}
