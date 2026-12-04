CREATE TABLE space_milestones (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pinned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  pinned_at INTEGER NOT NULL,
  UNIQUE(space_id, ticket_id)
);
--> statement-breakpoint
CREATE INDEX space_milestones_space_idx ON space_milestones(space_id, pinned_at DESC);
