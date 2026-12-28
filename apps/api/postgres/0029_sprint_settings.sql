-- Opt-in sprint planning; no existing board configuration is rewritten.
CREATE TABLE board_sprint_settings (
 board_id TEXT PRIMARY KEY NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1
);
CREATE TRIGGER board_sprint_settings_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_sprint_settings
FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
