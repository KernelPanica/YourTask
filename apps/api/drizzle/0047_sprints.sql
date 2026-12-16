CREATE TABLE board_sprints (
  id TEXT PRIMARY KEY NOT NULL,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  end_date TEXT,
  state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'active', 'closed')),
  started_at INTEGER,
  closed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX board_sprints_active_idx ON board_sprints(board_id) WHERE state = 'active';
--> statement-breakpoint
CREATE TABLE sprint_tickets (
  sprint_id TEXT NOT NULL REFERENCES board_sprints(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  PRIMARY KEY(sprint_id, ticket_id)
);
--> statement-breakpoint
CREATE TABLE sprint_closing_tickets (
  sprint_id TEXT NOT NULL REFERENCES board_sprints(id) ON DELETE CASCADE,
  ticket_id TEXT REFERENCES tickets(id) ON DELETE SET NULL,
  ticket_key TEXT NOT NULL,
  title TEXT NOT NULL,
  status_name TEXT NOT NULL,
  category TEXT NOT NULL,
  PRIMARY KEY(sprint_id, ticket_key)
);
