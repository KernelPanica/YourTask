import { existsSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PostgresSliceDatabase } from "./client.mjs";
const marker = process.env.TEST_RUNTIME_MARKER;
async function wait(suffix) {
  const deadline = Date.now() + 30000;
  while (!existsSync(marker + suffix)) {
    if (Date.now() > deadline) throw Error("Fixture orchestration timed out: " + suffix);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}
const db = new PostgresSliceDatabase(process.env.TEST_POSTGRES_URL);
try {
  await db.exec("CREATE TABLE runtime_reconnect_fixture (id text PRIMARY KEY)");
  await db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("persisted");
  writeFileSync(marker + ".ready", "ready");
  await wait(".offline");
  await assert.rejects(() => db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("failed-outage-write"));
  writeFileSync(marker + ".failed", "failed closed");
  await wait(".resume");
  assert.deepEqual(await db.prepare("SELECT id FROM runtime_reconnect_fixture ORDER BY id").all(), [
    { id: "persisted" },
  ]);
  // Deliberately keep an uncommitted write across a second server restart.
  await assert.rejects(() =>
    db.transaction(async () => {
      await db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("interrupted-transaction");
      writeFileSync(marker + ".transaction", "transaction active");
      await wait(".resumed-transaction");
      await db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("must-not-resume");
    })(),
  );
  assert.equal(db.inTransaction, false);
  assert.deepEqual(await db.prepare("SELECT id FROM runtime_reconnect_fixture ORDER BY id").all(), [
    { id: "persisted" },
  ]);
  console.log(
    "Same adapter recovered after outage; failed writes were not replayed; interrupted transaction rolled back.",
  );
} finally {
  await db.close();
}
