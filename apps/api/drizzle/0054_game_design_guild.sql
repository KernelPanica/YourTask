-- Preserve the existing designation once. Future renames never grant or remove it.
ALTER TABLE guilds ADD COLUMN is_game_design INTEGER NOT NULL DEFAULT 0 CHECK (is_game_design IN (0,1));
--> statement-breakpoint
UPDATE guilds SET is_game_design=1 WHERE lower(key)='gd' OR name IN ('ГД','Гд','гД','гд');
