CREATE TABLE automation_rules (
 id text PRIMARY KEY NOT NULL,
 space_id text NOT NULL REFERENCES spaces(id),
 name text NOT NULL,
 enabled BIGINT NOT NULL DEFAULT 1,
 event text NOT NULL CHECK (event IN ('ticket_created', 'status_changed')),
 conditions text NOT NULL,
 action text NOT NULL,
 author_id text NOT NULL REFERENCES users(id),
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
CREATE INDEX automation_rules_space ON automation_rules(space_id, enabled);
CREATE TABLE automation_runs (
 id text PRIMARY KEY NOT NULL,
 rule_id text NOT NULL REFERENCES automation_rules(id),
 ticket_id text NOT NULL REFERENCES tickets(id),
 event_id text NOT NULL,
 actor_id text NOT NULL REFERENCES users(id),
 at BIGINT NOT NULL,
 result text NOT NULL CHECK (result IN ('running', 'applied', 'skipped', 'failed')),
 detail text NOT NULL,
 UNIQUE(rule_id, event_id)
);
CREATE INDEX automation_runs_rule ON automation_runs(rule_id, at);
