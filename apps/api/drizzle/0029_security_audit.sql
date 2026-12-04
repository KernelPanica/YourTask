-- Reject conflicting inserts before SQLite conflict handling can replace a journal row.
-- UPDATE and DELETE are already forbidden by the original journal triggers (0007).
CREATE TRIGGER `security_events_no_conflicting_insert` BEFORE INSERT ON `security_events`
WHEN EXISTS (SELECT 1 FROM `security_events` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'security log is append-only');
END;
