import { randomUUID } from "node:crypto";
import { createFixtureSchema } from "./postgres-test-schema.js";
import { expect, test } from "vitest";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import type { Database } from "../src/db/index.js";
import type { PostgresDatabase } from "../src/db/postgres.js";
import { migratePostgres } from "../src/db/postgres-migrations.js";
import { maintenanceService } from "../src/maintenance.js";

const url = process.env.TEST_POSTGRES_URL;
test.skipIf(!url)("PostgreSQL maintenance shares its admission fence and manual state across connections", async () => {
  const admin = new PostgresSliceDatabase(url!);
  const schema = "maintenance_" + randomUUID().replaceAll("-", "");
  await createFixtureSchema(admin, schema);
  const selected = new URL(url!);
  selected.searchParams.set("options", "-csearch_path=" + schema + ",public");
  const first = new PostgresSliceDatabase(selected.href);
  const second = new PostgresSliceDatabase(selected.href);
  try {
    await migratePostgres(first as unknown as PostgresDatabase);
    const maintenance = await maintenanceService(first as unknown as Database);
    const peer = await maintenanceService(second as unknown as Database);
    expect(await maintenanceService(first as unknown as Database)).toBe(maintenance);
    const leave = await peer.enter();
    expect(leave).not.toBeNull();
    const token = await maintenance.acquireBackup();
    expect(await peer.enter()).toBeNull();
    expect(await peer.state()).toMatchObject({ enabled: true, backup: true, manual: false });
    let drained = false;
    const waiting = maintenance.drain().then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(drained).toBe(false);
    await expect(maintenance.drain(undefined, 1)).rejects.toThrow("could not drain");
    await maintenance.releaseBackup("wrong-token");
    expect((await peer.state()).backup).toBe(true);
    await leave!();
    await waiting;
    await maintenance.setManual(true, { id: null, name: "PostgreSQL fixture" });
    await maintenance.releaseBackup(token);
    expect(await peer.state()).toMatchObject({ enabled: true, backup: false, manual: true });
    await expect(peer.setManual(false, { id: "missing-actor", name: "Invalid actor" })).rejects.toThrow();
    expect((await peer.state()).manual).toBe(true);
    await peer.setManual(false, { id: null, name: "PostgreSQL fixture" });
    const resumed = await maintenance.enter();
    expect(resumed).not.toBeNull();
    await resumed!();
  } finally {
    await first.close();
    await second.close();
    await admin.exec(`DROP SCHEMA ${schema} CASCADE`);
    await admin.close();
  }
});
