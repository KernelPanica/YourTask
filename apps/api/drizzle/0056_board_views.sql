-- Shared filters are opt-in per board. Catalog ownership never grants ticket access.
CREATE TABLE board_filter_catalog (
 id TEXT PRIMARY KEY NOT NULL,
 origin_board_id TEXT NOT NULL REFERENCES boards(id),
 name TEXT NOT NULL,
 query TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,
 created_by TEXT NOT NULL REFERENCES users(id),
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE TABLE board_filter_attachments (
 board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 filter_id TEXT NOT NULL REFERENCES board_filter_catalog(id) ON DELETE CASCADE,
 PRIMARY KEY(board_id, filter_id)
);
--> statement-breakpoint
CREATE TABLE board_hierarchy_views (
 id TEXT PRIMARY KEY NOT NULL,
 board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 type_ids TEXT NOT NULL,
 child_depth INTEGER NOT NULL CHECK(child_depth >= -1 AND child_depth <= 50),
 version INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
-- Short-lived selection membership, never an access grant. ACL is reevaluated on every use.
CREATE TABLE board_selection_snapshots (
 id TEXT PRIMARY KEY NOT NULL,
 board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 actor_id TEXT NOT NULL REFERENCES users(id),
 expires_at BIGINT NOT NULL,
 ticket_ids TEXT NOT NULL
);
