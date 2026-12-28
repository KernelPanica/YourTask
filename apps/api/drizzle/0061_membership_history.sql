-- Coverage begins at installation. Existing rows are observations, never guessed join dates.
CREATE TABLE membership_history_coverage (id INTEGER PRIMARY KEY CHECK(id=1),started_at INTEGER NOT NULL);
--> statement-breakpoint
INSERT INTO membership_history_coverage(id,started_at) VALUES(1,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER));
--> statement-breakpoint
CREATE TABLE membership_history (id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL CHECK(kind IN ('team','guild')),group_id TEXT NOT NULL,user_id TEXT NOT NULL,at INTEGER NOT NULL,event TEXT NOT NULL CHECK(event IN ('present','join','leave')));
--> statement-breakpoint
CREATE INDEX membership_history_person ON membership_history(user_id,kind,group_id,at,id);
--> statement-breakpoint
CREATE INDEX membership_history_group ON membership_history(kind,group_id,user_id,at,id);
--> statement-breakpoint
INSERT INTO membership_history(kind,group_id,user_id,at,event) SELECT 'team',team_id,user_id,(SELECT started_at FROM membership_history_coverage WHERE id=1),'present' FROM feature_team_members;
--> statement-breakpoint
INSERT INTO membership_history(kind,group_id,user_id,at,event) SELECT 'guild',guild_id,user_id,(SELECT started_at FROM membership_history_coverage WHERE id=1),'present' FROM guild_members;
--> statement-breakpoint
CREATE TRIGGER membership_team_insert AFTER INSERT ON feature_team_members BEGIN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('team',NEW.team_id,NEW.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
--> statement-breakpoint
CREATE TRIGGER membership_team_delete AFTER DELETE ON feature_team_members BEGIN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('team',OLD.team_id,OLD.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave'); END;
--> statement-breakpoint
CREATE TRIGGER membership_team_update AFTER UPDATE OF team_id,user_id ON feature_team_members WHEN OLD.team_id<>NEW.team_id OR OLD.user_id<>NEW.user_id BEGIN
INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('team',OLD.team_id,OLD.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave');
INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('team',NEW.team_id,NEW.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
--> statement-breakpoint
CREATE TRIGGER membership_guild_insert AFTER INSERT ON guild_members BEGIN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('guild',NEW.guild_id,NEW.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
--> statement-breakpoint
CREATE TRIGGER membership_guild_delete AFTER DELETE ON guild_members BEGIN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('guild',OLD.guild_id,OLD.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave'); END;
--> statement-breakpoint
CREATE TRIGGER membership_guild_update AFTER UPDATE OF guild_id,user_id ON guild_members WHEN OLD.guild_id<>NEW.guild_id OR OLD.user_id<>NEW.user_id BEGIN
INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('guild',OLD.guild_id,OLD.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave');
INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('guild',NEW.guild_id,NEW.user_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
