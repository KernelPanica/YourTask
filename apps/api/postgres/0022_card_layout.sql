CREATE TABLE ticket_card_layouts (
 type_id TEXT NOT NULL REFERENCES ticket_types(id) ON DELETE CASCADE,
 space_key TEXT NOT NULL DEFAULT '',
 groups_json TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(type_id, space_key)
);
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN description_sections TEXT NOT NULL DEFAULT '{}';
