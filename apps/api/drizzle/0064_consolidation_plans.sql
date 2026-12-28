-- Actor-scoped reviewed packages. No enabled actions, deletion or grant changes.
CREATE TABLE consolidation_plans (
 id TEXT PRIMARY KEY NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 state TEXT NOT NULL CHECK(state IN ('planned','applied','cancelled','undone')),
 command TEXT NOT NULL,
 ticket_ids TEXT NOT NULL,
 before_state TEXT NOT NULL,
 after_state TEXT,
 result TEXT,
 security_digest TEXT NOT NULL,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX consolidation_plans_actor_idx ON consolidation_plans(actor_id,created_at);
