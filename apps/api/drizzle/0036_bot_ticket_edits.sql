CREATE TABLE bot_ticket_credentials (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  subject text NOT NULL,
  client text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE bot_ticket_plans (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject text NOT NULL,
  client text NOT NULL,
  credential_id text NOT NULL,
  ticket_id text NOT NULL,
  ticket_key text NOT NULL,
  expected_version integer NOT NULL CHECK (expected_version >= 1),
  diff text NOT NULL,
  revision text NOT NULL,
  undo_of text REFERENCES bot_ticket_plans(id) ON DELETE CASCADE,
  execution_hash text NOT NULL UNIQUE,
  expires_at integer NOT NULL,
  confirmed_at integer,
  confirmed_revision text,
  applied_version integer,
  idempotency_hash text,
  CHECK ((confirmed_at IS NULL) = (confirmed_revision IS NULL)),
  CHECK (confirmed_revision IS NULL OR confirmed_revision = revision),
  CHECK ((applied_version IS NULL) = (idempotency_hash IS NULL)),
  CHECK (applied_version IS NULL OR confirmed_at IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX bot_ticket_one_applied_undo ON bot_ticket_plans(undo_of)
WHERE undo_of IS NOT NULL AND applied_version IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX bot_ticket_one_key_per_user ON bot_ticket_plans(user_id, client, idempotency_hash)
WHERE idempotency_hash IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER bot_ticket_plan_immutable
BEFORE UPDATE OF id, user_id, subject, client, credential_id, ticket_id, ticket_key,
  expected_version, diff, revision, undo_of, execution_hash ON bot_ticket_plans
BEGIN
  SELECT RAISE(ABORT, 'Bot ticket plan is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER bot_ticket_credentials_user_changed
AFTER UPDATE OF yourspace_subject, deactivated_at ON users
WHEN OLD.yourspace_subject IS NOT NEW.yourspace_subject OR NEW.deactivated_at IS NOT NULL
BEGIN
  DELETE FROM bot_ticket_credentials WHERE user_id = NEW.id;
END;
