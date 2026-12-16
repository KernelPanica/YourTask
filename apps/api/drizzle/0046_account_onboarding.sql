CREATE TABLE user_onboarding (
  user_id text PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visited_at integer NOT NULL,
  outcome text CHECK (outcome IN ('completed', 'skipped')),
  finished_at integer
);
--> statement-breakpoint
-- Returning accounts keep their existing experience; replay is available in the profile.
INSERT INTO user_onboarding (user_id, visited_at)
SELECT id, last_login_at FROM users WHERE last_login_at IS NOT NULL;
