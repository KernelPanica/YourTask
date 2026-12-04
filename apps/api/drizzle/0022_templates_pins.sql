-- YT-21: templates are immutable snapshots when instantiated; pins belong to a space or board.
CREATE TABLE board_templates (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  parameter_kind TEXT CHECK (parameter_kind IS NULL OR parameter_kind IN ('team', 'guild')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX board_templates_space_name_unique ON board_templates(space_id, name COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX board_templates_space_idx ON board_templates(space_id, created_at);
--> statement-breakpoint

CREATE TABLE board_template_instances (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);
--> statement-breakpoint

CREATE TABLE space_templates (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX space_templates_name_unique ON space_templates(name COLLATE NOCASE);
--> statement-breakpoint

CREATE TABLE space_template_instances (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);
--> statement-breakpoint

-- Keep the applied snapshot with each space so later template edits never flow into an instance.
CREATE TABLE space_template_installs (
  space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint

CREATE TABLE pinned_links (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE,
  board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK ((space_id IS NOT NULL) + (board_id IS NOT NULL) = 1)
);
--> statement-breakpoint
CREATE INDEX pinned_links_space_idx ON pinned_links(space_id, position, id);
--> statement-breakpoint
CREATE INDEX pinned_links_board_idx ON pinned_links(board_id, position, id);
