CREATE TABLE notification_email_settings (
  user_id text PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled integer NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  mode text NOT NULL DEFAULT 'batched' CHECK (mode IN ('batched', 'morning')),
  timezone text NOT NULL DEFAULT 'UTC',
  morning_hour integer NOT NULL DEFAULT 9 CHECK (morning_hour BETWEEN 0 AND 23)
);
--> statement-breakpoint
ALTER TABLE event_queue ADD COLUMN next_attempt_at integer;
--> statement-breakpoint
ALTER TABLE event_queue ADD COLUMN lease_until integer;
--> statement-breakpoint
CREATE INDEX event_queue_email_pending_idx ON event_queue (user_id, created_at)
  WHERE channel = 'email' AND delivered_at IS NULL AND attempts < 10;
--> statement-breakpoint
CREATE INDEX event_queue_email_due_idx ON event_queue (next_attempt_at, created_at, id)
  WHERE channel = 'email' AND delivered_at IS NULL AND attempts < 10;
--> statement-breakpoint
CREATE TABLE filter_subscriptions (
  id text PRIMARY KEY NOT NULL,
  filter_id text NOT NULL REFERENCES saved_filters(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query_snapshot text NOT NULL,
  space_id_snapshot text,
  created_at integer NOT NULL,
  updated_at integer NOT NULL,
  UNIQUE (filter_id, user_id)
);
--> statement-breakpoint
CREATE TABLE filter_subscription_matches (
  subscription_id text NOT NULL REFERENCES filter_subscriptions(id) ON DELETE CASCADE,
  ticket_id text NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  PRIMARY KEY (subscription_id, ticket_id)
);
--> statement-breakpoint
CREATE INDEX filter_subscription_matches_ticket_idx ON filter_subscription_matches (ticket_id);
