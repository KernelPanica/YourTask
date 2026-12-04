CREATE TABLE bot_notification_credentials (
  user_id text PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at integer NOT NULL,
  expires_at integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE notification_feed_counters (
  user_id text PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 0)
);
--> statement-breakpoint
CREATE TABLE notification_feed_state (
  notification_id text PRIMARY KEY NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  UNIQUE (user_id, revision)
);
--> statement-breakpoint
INSERT INTO notification_feed_state (notification_id, user_id, revision)
SELECT id, user_id, row_number() OVER (PARTITION BY user_id ORDER BY coalesce(updated_at, created_at), id)
FROM notifications;
--> statement-breakpoint
INSERT INTO notification_feed_counters (user_id, revision)
SELECT user_id, max(revision) FROM notification_feed_state GROUP BY user_id;
--> statement-breakpoint
CREATE TRIGGER notifications_feed_insert AFTER INSERT ON notifications
BEGIN
  INSERT INTO notification_feed_counters (user_id, revision) VALUES (NEW.user_id, 1)
    ON CONFLICT (user_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO notification_feed_state (notification_id, user_id, revision)
    SELECT NEW.id, NEW.user_id, revision FROM notification_feed_counters WHERE user_id = NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER notifications_feed_update AFTER UPDATE ON notifications
BEGIN
  INSERT INTO notification_feed_counters (user_id, revision) VALUES (NEW.user_id, 1)
    ON CONFLICT (user_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO notification_feed_state (notification_id, user_id, revision)
    SELECT NEW.id, NEW.user_id, revision FROM notification_feed_counters WHERE user_id = NEW.user_id
    ON CONFLICT (notification_id) DO UPDATE SET user_id = excluded.user_id, revision = excluded.revision;
END;
--> statement-breakpoint
CREATE TRIGGER bot_notification_credentials_user_changed
AFTER UPDATE OF yourspace_subject, deactivated_at ON users
WHEN OLD.yourspace_subject IS NOT NEW.yourspace_subject OR NEW.deactivated_at IS NOT NULL
BEGIN
  DELETE FROM bot_notification_credentials WHERE user_id = NEW.id;
END;
