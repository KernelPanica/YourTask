-- A board pins a reference. Search stays the owner of the name, predicate and access scope.
CREATE TABLE board_saved_filters (
 board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 filter_id TEXT NOT NULL REFERENCES saved_filters(id) ON DELETE CASCADE,
 PRIMARY KEY (board_id, filter_id)
);
--> statement-breakpoint
CREATE INDEX board_saved_filters_source ON board_saved_filters(filter_id);
--> statement-breakpoint
CREATE TRIGGER saved_filter_unpin AFTER UPDATE OF shared, space_id, dashboard_widgets ON saved_filters
WHEN NEW.shared <> 1 OR NEW.space_id IS NOT OLD.space_id OR NEW.dashboard_widgets IS NOT NULL
BEGIN DELETE FROM board_saved_filters WHERE filter_id=NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER board_saved_filters_active BEFORE INSERT ON board_saved_filters
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE deleted_at IS NOT NULL AND
(space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) OR space_id=(SELECT space_id FROM saved_filters WHERE id=NEW.filter_id)))
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
