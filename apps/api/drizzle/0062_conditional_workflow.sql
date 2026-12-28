-- Empty opt-in catalogue. No existing types, templates, tickets or settings are changed.
CREATE TABLE conditional_workflow_rules (
 id TEXT PRIMARY KEY NOT NULL,
 type_id TEXT NOT NULL REFERENCES ticket_types(id) ON DELETE CASCADE,
 space_key TEXT NOT NULL DEFAULT '',
 name TEXT NOT NULL,
 conditions_json TEXT NOT NULL,
 status_ids TEXT NOT NULL,
 requirements_json TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE ticket_workflow_activations (
 ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
 rule_id TEXT NOT NULL REFERENCES conditional_workflow_rules(id) ON DELETE CASCADE,
 activated_at INTEGER NOT NULL,
 PRIMARY KEY(ticket_id, rule_id)
);
--> statement-breakpoint
ALTER TABLE ticket_templates ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
CREATE TABLE ticket_type_retirements (
 type_id TEXT PRIMARY KEY NOT NULL REFERENCES ticket_types(id) ON DELETE CASCADE,
 target_type_id TEXT REFERENCES ticket_types(id),
 creation_disabled INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1,
 updated_by TEXT NOT NULL REFERENCES users(id),
 updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX conditional_workflow_type_scope_idx ON conditional_workflow_rules(type_id,space_key);
--> statement-breakpoint
CREATE INDEX workflow_activation_rule_idx ON ticket_workflow_activations(rule_id);
