-- Reporting evidence only. A change of manager never grants or revokes access here.
CREATE TABLE management_history (id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL CHECK(kind IN ('team','guild')),group_id TEXT NOT NULL,user_id TEXT NOT NULL,at INTEGER NOT NULL,event TEXT NOT NULL CHECK(event IN ('present','join','leave')));
--> statement-breakpoint
CREATE INDEX management_history_person ON management_history(user_id,kind,group_id,at,id);
--> statement-breakpoint
INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'team',id,pm_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'present' FROM feature_teams WHERE pm_id IS NOT NULL;
--> statement-breakpoint
INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'guild',id,lead_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'present' FROM guilds WHERE lead_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER observe_team_manager_insert AFTER INSERT ON feature_teams WHEN NEW.pm_id IS NOT NULL BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES('team',NEW.id,NEW.pm_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
--> statement-breakpoint
CREATE TRIGGER observe_team_manager_update AFTER UPDATE OF pm_id ON feature_teams WHEN OLD.pm_id IS NOT NEW.pm_id BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'team',OLD.id,OLD.pm_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave' WHERE OLD.pm_id IS NOT NULL; INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'team',NEW.id,NEW.pm_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join' WHERE NEW.pm_id IS NOT NULL; END;
--> statement-breakpoint
CREATE TRIGGER observe_team_manager_delete AFTER DELETE ON feature_teams WHEN OLD.pm_id IS NOT NULL BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES('team',OLD.id,OLD.pm_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave'); END;
--> statement-breakpoint
CREATE TRIGGER observe_guild_manager_insert AFTER INSERT ON guilds WHEN NEW.lead_id IS NOT NULL BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES('guild',NEW.id,NEW.lead_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join'); END;
--> statement-breakpoint
CREATE TRIGGER observe_guild_manager_update AFTER UPDATE OF lead_id ON guilds WHEN OLD.lead_id IS NOT NEW.lead_id BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'guild',OLD.id,OLD.lead_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave' WHERE OLD.lead_id IS NOT NULL; INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'guild',NEW.id,NEW.lead_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'join' WHERE NEW.lead_id IS NOT NULL; END;
--> statement-breakpoint
CREATE TRIGGER observe_guild_manager_delete AFTER DELETE ON guilds WHEN OLD.lead_id IS NOT NULL BEGIN INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES('guild',OLD.id,OLD.lead_id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'leave'); END;
