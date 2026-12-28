-- Opt-in sprint planning; no existing board configuration is rewritten.
CREATE TABLE board_sprint_settings (
 board_id TEXT PRIMARY KEY NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TRIGGER board_sprint_settings_active_space_insert BEFORE INSERT ON board_sprint_settings
WHEN EXISTS (SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=NEW.board_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_sprint_settings_active_space_update BEFORE UPDATE ON board_sprint_settings
WHEN EXISTS (SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id IN (NEW.board_id,OLD.board_id) AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_sprint_settings_active_space_delete BEFORE DELETE ON board_sprint_settings
WHEN EXISTS (SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=OLD.board_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
