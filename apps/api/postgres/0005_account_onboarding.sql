CREATE TABLE user_onboarding (
  user_id text PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visited_at bigint NOT NULL,
  outcome text CHECK (outcome IN ('completed', 'skipped')),
  finished_at bigint
);

-- Returning accounts keep their existing experience; replay is available in the profile.
INSERT INTO user_onboarding (user_id, visited_at)
SELECT id, last_login_at FROM users WHERE last_login_at IS NOT NULL;
