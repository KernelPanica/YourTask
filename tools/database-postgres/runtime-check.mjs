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
  db.exec("CREATE TABLE runtime_reconnect_fixture (id text PRIMARY KEY)");
  db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("persisted");
  writeFileSync(marker + ".ready", "ready");
  await wait(".offline");
  assert.throws(() => db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("failed-outage-write"));
  writeFileSync(marker + ".failed", "failed closed");
  await wait(".resume");
  assert.deepEqual(db.prepare("SELECT id FROM runtime_reconnect_fixture ORDER BY id").all(), [{ id: "persisted" }]);
  // Deliberately keep an uncommitted write across a second server restart.
  assert.throws(() =>
    db.transaction(() => {
      db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("interrupted-transaction");
      writeFileSync(marker + ".transaction", "transaction active");
      const deadline = Date.now() + 30000,
        state = new Int32Array(new SharedArrayBuffer(4));
      while (!existsSync(marker + ".resumed-transaction")) {
        if (Date.now() > deadline) throw Error("Fixture transaction restart timed out");
        Atomics.wait(state, 0, 0, 30);
      }
      db.prepare("INSERT INTO runtime_reconnect_fixture VALUES (?)").run("must-not-resume");
    })(),
  );
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.prepare("SELECT id FROM runtime_reconnect_fixture ORDER BY id").all(), [{ id: "persisted" }]);
  console.log(
    "Same adapter recovered after outage; failed writes were not replayed; interrupted transaction rolled back.",
  );
} finally {
  await db.close();
}
