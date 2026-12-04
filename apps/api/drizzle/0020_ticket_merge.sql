-- Redirect tombstones retain immutable history and imported legacy numbers.
CREATE TABLE ticket_redirects (
  source_id text PRIMARY KEY NOT NULL REFERENCES tickets(id),
  target_id text NOT NULL REFERENCES tickets(id),
  created_by text NOT NULL REFERENCES users(id),
  created_at integer NOT NULL,
  CHECK (source_id <> target_id)
);
--> statement-breakpoint
CREATE INDEX ticket_redirects_target_idx ON ticket_redirects(target_id);
--> statement-breakpoint
-- Moving a comment must also move its full-text search entry.
DROP TRIGGER comment_text_update;
--> statement-breakpoint
CREATE TRIGGER comment_text_update AFTER UPDATE OF body, deleted_at, ticket_id ON ticket_comments
BEGIN
  DELETE FROM comment_text WHERE rowid = old.rowid;
  INSERT INTO comment_text (rowid, ticket_id, body)
  SELECT new.rowid, new.ticket_id, replace(replace(new.body, 'ё', 'е'), 'Ё', 'Е') WHERE new.deleted_at IS NULL;
END;
