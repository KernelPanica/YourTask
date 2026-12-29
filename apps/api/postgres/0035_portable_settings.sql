CREATE TABLE task_planning_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL,
  settings TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by TEXT NOT NULL
);
-- The boards-only release already created and populated this ledger at startup.
CREATE TABLE IF NOT EXISTS task_data_upgrades (id TEXT PRIMARY KEY);
