CREATE TABLE backup_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  hour_utc INTEGER NOT NULL DEFAULT 2 CHECK (hour_utc BETWEEN 0 AND 23),
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
  last_run_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT,
  running_since INTEGER,
  last_scheduled_day TEXT
);
--> statement-breakpoint
INSERT INTO backup_settings (id) VALUES (1);
