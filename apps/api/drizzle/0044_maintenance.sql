CREATE TABLE maintenance_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  manual INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
  backup_token TEXT,
  backup_pid INTEGER,
  backup_host TEXT
);
--> statement-breakpoint
INSERT INTO maintenance_state (id) VALUES (1);
--> statement-breakpoint
CREATE TABLE maintenance_operations (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  owner_pid INTEGER NOT NULL,
  owner_host TEXT NOT NULL,
  started_at BIGINT NOT NULL
);
