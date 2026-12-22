-- Role capabilities, scoped design, protected spaces and explicit grant provenance.
ALTER TABLE spaces ADD COLUMN access_policy TEXT NOT NULL DEFAULT 'open' CHECK (access_policy IN ('open','pm','direct'));
--> statement-breakpoint
ALTER TABLE access_grants ADD COLUMN issued_as TEXT NOT NULL DEFAULT 'admin' CHECK (issued_as IN ('admin','pm','protected'));
--> statement-breakpoint
ALTER TABLE access_profiles ADD COLUMN home_space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE access_profiles ADD COLUMN base_rank INTEGER NOT NULL DEFAULT 30 CHECK (base_rank BETWEEN 1 AND 90);
--> statement-breakpoint
CREATE INDEX access_profiles_home_space ON access_profiles(home_space_id);
--> statement-breakpoint
CREATE TABLE access_bootstrap (id INTEGER PRIMARY KEY CHECK(id=1), imported_at BIGINT);
--> statement-breakpoint
INSERT INTO access_bootstrap(id) VALUES (1);
--> statement-breakpoint
UPDATE access_grants SET issued_as = CASE WHEN substr(id,1,3)='pm-' THEN 'pm' ELSE 'protected' END WHERE substr(id,1,3)='pm-' OR substr(id,1,7)='direct-';
--> statement-breakpoint
UPDATE sessions SET revoked_at=COALESCE(revoked_at,1797900000000),lens_kind=NULL,lens_id=NULL,lens_show=0 WHERE lens_kind IS NOT NULL;
--> statement-breakpoint
UPDATE users SET show_profile_id=NULL WHERE show_profile_id IS NOT NULL;
--> statement-breakpoint
UPDATE access_profiles SET name='ПМ',base_rank=60,rights='{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"],"create":["all"],"edit":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"bulk":["all"],"boards_space":["all"],"boards_personal":["all"],"restore":["all"],"export":["all"],"tags":["all"],"frozen":["all"],"directory":["all"],"automation":["all"],"wip_override":["all"],"plan":["all"],"delegate":["all"],"manage_types":["all"]}' WHERE is_system=1 AND key='team_pm';
--> statement-breakpoint
UPDATE access_profiles SET name='Лид',base_rank=70,rights='{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"],"create":["all"],"edit":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"bulk":["all"],"boards_space":["all"],"boards_personal":["all"],"restore":["all"],"export":["all"],"tags":["all"],"frozen":["all"],"directory":["all"],"automation":["all"],"wip_override":["all"],"plan":["all"],"visibility":["all"],"configure":["all"],"delegate":["all"],"manage_roles":["all"],"manage_types":["all"]}' WHERE is_system=1 AND key='guild_lead';
--> statement-breakpoint
UPDATE access_profiles SET name='Участник',base_rank=40,rights='{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"]}' WHERE is_system=1 AND key='member';
--> statement-breakpoint
UPDATE access_profiles SET name='Наблюдатель',base_rank=20,rights='{"view":["all"],"comment":["all"]}' WHERE is_system=1 AND key='observer';
--> statement-breakpoint
UPDATE access_profiles SET name='Администратор пространства',base_rank=70,rights='{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"],"create":["all"],"edit":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"bulk":["all"],"boards_space":["all"],"boards_personal":["all"],"restore":["all"],"export":["all"],"tags":["all"],"frozen":["all"],"directory":["all"],"automation":["all"],"wip_override":["all"],"plan":["all"],"view_absence_reason":["all"],"grant":["all"],"visibility":["all"],"configure":["all"],"assistant":["all"],"manage_roles":["all"]}' WHERE is_system=1 AND key='space_admin';
--> statement-breakpoint
UPDATE access_profiles SET name='Суперадмин',base_rank=90,rights='{"view":["all"],"comment":["all"],"attach":["all"],"create":["all"],"edit":["all"],"status":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"visibility":["all"],"bulk":["all"],"assistant":["all"],"boards_space":["all"],"boards_personal":["all"],"configure":["all"],"automation":["all"],"wip_override":["all"],"grant":["all"],"delegate":["all"],"plan":["all"],"view_absence_reason":["all"],"manage_roles":["all"],"manage_types":["all"],"administer":["all"],"org":["all"],"purge":["all"],"restore":["all"],"export":["all"],"directory":["all"],"tags":["all"],"frozen":["all"]}' WHERE is_system=1 AND key='superadmin';
--> statement-breakpoint
INSERT INTO access_profiles(id,key,name,rights,base_rank,is_system,is_test,created_at,updated_at)
  VALUES (CASE WHEN EXISTS (SELECT 1 FROM access_profiles WHERE id='profile-reader') THEN lower(hex(randomblob(16))) ELSE 'profile-reader' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM access_profiles WHERE key='reader') THEN 'reader'
       WHEN NOT EXISTS (SELECT 1 FROM access_profiles WHERE key='system:reader') THEN 'system:reader'
       ELSE 'system:reader:' || lower(hex(randomblob(16))) END,'Читатель','{"view":["all"]}',10,1,0,1797900000000,1797900000000);
--> statement-breakpoint
INSERT INTO access_profiles(id,key,name,rights,base_rank,is_system,is_test,created_at,updated_at)
  VALUES (CASE WHEN EXISTS (SELECT 1 FROM access_profiles WHERE id='profile-administrator') THEN lower(hex(randomblob(16))) ELSE 'profile-administrator' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM access_profiles WHERE key='administrator') THEN 'administrator'
       WHEN NOT EXISTS (SELECT 1 FROM access_profiles WHERE key='system:administrator') THEN 'system:administrator'
       ELSE 'system:administrator:' || lower(hex(randomblob(16))) END,'Администратор','{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"],"create":["all"],"edit":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"bulk":["all"],"boards_space":["all"],"boards_personal":["all"],"restore":["all"],"export":["all"],"tags":["all"],"frozen":["all"],"directory":["all"],"automation":["all"],"wip_override":["all"],"plan":["all"],"visibility":["all"],"configure":["all"],"delegate":["all"],"manage_roles":["all"],"manage_types":["all"],"view_absence_reason":["all"],"grant":["all"],"org":["all"],"purge":["all"],"assistant":["all"],"administer":["all"]}',80,1,0,1797900000000,1797900000000);
