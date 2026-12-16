CREATE TABLE automation_rules (
 id TEXT PRIMARY KEY NOT NULL,
 space_id TEXT NOT NULL REFERENCES spaces(id),
 name TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1,
 event TEXT NOT NULL CHECK (event IN ('ticket_created', 'status_changed')),
 conditions TEXT NOT NULL,
 action TEXT NOT NULL,
 author_id TEXT NOT NULL REFERENCES users(id),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX automation_rules_space ON automation_rules(space_id, enabled);
--> statement-breakpoint
CREATE TABLE automation_runs (
 id TEXT PRIMARY KEY NOT NULL,
 rule_id TEXT NOT NULL REFERENCES automation_rules(id),
 ticket_id TEXT NOT NULL REFERENCES tickets(id),
 event_id TEXT NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 at INTEGER NOT NULL,
 result TEXT NOT NULL CHECK (result IN ('running', 'applied', 'skipped', 'failed')),
 detail TEXT NOT NULL,
 UNIQUE(rule_id, event_id)
);
--> statement-breakpoint
CREATE INDEX automation_runs_rule ON automation_runs(rule_id, at);
