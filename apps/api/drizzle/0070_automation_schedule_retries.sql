-- Keep prior failures immutable when a failed transition releases its unique execution slot.
CREATE TABLE automation_schedule_failed_runs (
 id TEXT PRIMARY KEY NOT NULL,
 rule_id TEXT NOT NULL REFERENCES automation_schedules(id),
 rule_version INTEGER NOT NULL,
 period_key TEXT NOT NULL,
 target_key TEXT NOT NULL,
 ticket_id TEXT REFERENCES tickets(id),
 at BIGINT NOT NULL,
 result TEXT NOT NULL CHECK(result='failed'),
 detail TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX automation_schedule_failed_runs_rule_idx ON automation_schedule_failed_runs(rule_id,at);
