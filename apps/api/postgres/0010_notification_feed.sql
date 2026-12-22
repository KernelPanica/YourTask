-- PostgreSQL's initial table snapshot did not include SQLite's feed triggers.
-- Keep existing positions (including those of pruned items) and append missing rows.
LOCK TABLE notifications, users IN SHARE ROW EXCLUSIVE MODE;
WITH latest AS (
  SELECT user_id, max(revision) AS revision FROM notification_feed_state GROUP BY user_id
)
INSERT INTO notification_feed_state (notification_id, user_id, revision)
SELECT n.id, n.user_id,
       greatest(coalesce(c.revision, 0), coalesce(l.revision, 0))
         + row_number() OVER (PARTITION BY n.user_id ORDER BY coalesce(n.updated_at, n.created_at), n.id)
FROM notifications n
LEFT JOIN notification_feed_counters c ON c.user_id = n.user_id
LEFT JOIN latest l ON l.user_id = n.user_id
WHERE NOT EXISTS (SELECT 1 FROM notification_feed_state f WHERE f.notification_id = n.id AND f.user_id = n.user_id)
ON CONFLICT (notification_id) DO UPDATE SET user_id = excluded.user_id, revision = excluded.revision;

INSERT INTO notification_feed_counters (user_id, revision)
SELECT user_id, max(revision) FROM notification_feed_state GROUP BY user_id
ON CONFLICT (user_id) DO UPDATE
  SET revision = greatest(notification_feed_counters.revision, excluded.revision);

CREATE FUNCTION advance_notification_feed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_revision bigint;
BEGIN
  INSERT INTO notification_feed_counters (user_id, revision) VALUES (NEW.user_id, 1)
    ON CONFLICT (user_id) DO UPDATE SET revision = notification_feed_counters.revision + 1
    RETURNING revision INTO next_revision;
  INSERT INTO notification_feed_state (notification_id, user_id, revision)
    VALUES (NEW.id, NEW.user_id, next_revision)
    ON CONFLICT (notification_id) DO UPDATE SET user_id = excluded.user_id, revision = excluded.revision;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notifications_feed_change AFTER INSERT OR UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION advance_notification_feed();

DELETE FROM bot_notification_credentials c USING users u
WHERE c.user_id = u.id AND (c.subject IS DISTINCT FROM u.yourspace_subject OR u.deactivated_at IS NOT NULL);

CREATE FUNCTION revoke_bot_notification_credential() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM bot_notification_credentials WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bot_notification_credentials_user_changed
  AFTER UPDATE OF yourspace_subject, deactivated_at ON users
  FOR EACH ROW WHEN (OLD.yourspace_subject IS DISTINCT FROM NEW.yourspace_subject OR NEW.deactivated_at IS NOT NULL)
  EXECUTE FUNCTION revoke_bot_notification_credential();
