ALTER TABLE tickets ADD COLUMN history_incomplete INTEGER NOT NULL DEFAULT 0 CHECK (history_incomplete IN (0, 1));
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN imported_estimate_review INTEGER NOT NULL DEFAULT 0 CHECK (imported_estimate_review IN (0, 1));
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN imported_size TEXT CHECK (imported_size IN ('S', 'M', 'L'));
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN roadmap_group TEXT;
--> statement-breakpoint
CREATE TABLE import_records (
  kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  target_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target_version INTEGER,
  imported_at INTEGER NOT NULL,
  metadata TEXT,
  PRIMARY KEY (kind, source_key)
);
--> statement-breakpoint
CREATE TABLE import_ticket_aliases (
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  PRIMARY KEY (ticket_id, alias)
);
--> statement-breakpoint
CREATE INDEX import_ticket_aliases_lookup ON import_ticket_aliases (alias, ticket_id);
