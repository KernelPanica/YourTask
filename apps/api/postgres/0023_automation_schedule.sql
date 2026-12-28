-- No default rules or enabled schedules. All executions use the rule author's current rights.
CREATE TABLE automation_schedules (
 id TEXT PRIMARY KEY NOT NULL,
 space_id TEXT NOT NULL REFERENCES spaces(id),
 name TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 version INTEGER NOT NULL DEFAULT 1,
 config TEXT NOT NULL,
 trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('daily','weekly','date_field','event')),
 author_id TEXT NOT NULL REFERENCES users(id),
 created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX automation_schedules_enabled_idx ON automation_schedules(enabled,id);
--> statement-breakpoint
CREATE INDEX automation_schedules_event_idx ON automation_schedules(space_id,enabled,trigger_kind,id);
--> statement-breakpoint
CREATE TABLE automation_schedule_runs (
 id TEXT PRIMARY KEY NOT NULL,
 rule_id TEXT NOT NULL REFERENCES automation_schedules(id),
 rule_version INTEGER NOT NULL,
 period_key TEXT NOT NULL,
 target_key TEXT NOT NULL,
 ticket_id TEXT REFERENCES tickets(id),
 at BIGINT NOT NULL,
 result TEXT NOT NULL,
 detail TEXT NOT NULL DEFAULT '',
 UNIQUE(rule_id,period_key,target_key)
);
