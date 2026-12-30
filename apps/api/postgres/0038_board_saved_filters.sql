-- A board pins a reference. Search stays the owner of the name, predicate and access scope.
CREATE TABLE board_saved_filters (
 board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 filter_id TEXT NOT NULL REFERENCES saved_filters(id) ON DELETE CASCADE,
 PRIMARY KEY (board_id, filter_id)
);
CREATE INDEX board_saved_filters_source ON board_saved_filters(filter_id);
CREATE FUNCTION yourtask_unpin_saved_filter() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM board_saved_filters WHERE filter_id=NEW.id;
 RETURN NEW;
END $$;
CREATE TRIGGER saved_filter_unpin AFTER UPDATE OF shared, space_id, dashboard_widgets ON saved_filters
FOR EACH ROW WHEN (NEW.shared <> 1 OR NEW.space_id IS DISTINCT FROM OLD.space_id OR NEW.dashboard_widgets IS NOT NULL)
EXECUTE FUNCTION yourtask_unpin_saved_filter();
CREATE TRIGGER board_saved_filters_active BEFORE INSERT ON board_saved_filters
FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
