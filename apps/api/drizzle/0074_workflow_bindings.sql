CREATE TABLE workflow_type_bindings (
 type_id TEXT PRIMARY KEY REFERENCES ticket_types(id) ON DELETE CASCADE,
 config_json TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE workflow_scheme_bindings (
 scheme_id TEXT PRIMARY KEY REFERENCES status_schemes(id) ON DELETE CASCADE,
 roles_json TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1
);
