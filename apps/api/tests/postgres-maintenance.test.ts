import { randomUUID } from "node:crypto";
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
  admin.exec(`CREATE SCHEMA ${schema}`);
  const selected = new URL(url!);
  selected.searchParams.set("options", "-csearch_path=" + schema + ",public");
  const first = new PostgresSliceDatabase(selected.href);
  const second = new PostgresSliceDatabase(selected.href);
  try {
    migratePostgres(first as unknown as PostgresDatabase);
    const maintenance = maintenanceService(first as unknown as Database);
    const peer = maintenanceService(second as unknown as Database);
    const leave = peer.enter();
    expect(leave).not.toBeNull();
    const token = maintenance.acquireBackup();
    expect(peer.enter()).toBeNull();
    expect(peer.state()).toMatchObject({ enabled: true, backup: true, manual: false });
    let drained = false;
    const waiting = maintenance.drain().then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(drained).toBe(false);
    leave!();
    await waiting;
    maintenance.setManual(true, { id: null, name: "PostgreSQL fixture" });
    maintenance.releaseBackup(token);
    expect(peer.state()).toMatchObject({ enabled: true, backup: false, manual: true });
    peer.setManual(false, { id: null, name: "PostgreSQL fixture" });
    const resumed = maintenance.enter();
    expect(resumed).not.toBeNull();
    resumed!();
  } finally {
    await first.close();
    await second.close();
    admin.exec(`DROP SCHEMA ${schema} CASCADE`);
    await admin.close();
  }
});
