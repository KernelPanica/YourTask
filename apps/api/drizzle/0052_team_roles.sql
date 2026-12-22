-- Stock profiles only. Keep local roles and existing assignments intact.
ALTER TABLE spaces ADD COLUMN pm_claim_unassigned INTEGER NOT NULL DEFAULT 1 CHECK (pm_claim_unassigned IN (0,1));
--> statement-breakpoint
UPDATE access_profiles SET rights='{"view":["all"],"comment":["all"],"attach":["all"],"status":["all"],"create":["all"],"edit":["all"]}' WHERE is_system=1 AND key='member';
--> statement-breakpoint
UPDATE access_profiles SET rights='{"view":["all"],"comment":["managed_team"],"attach":["managed_team"],"status":["managed_team"],"create":["managed_team"],"edit":["managed_team"],"assign":["managed_team"],"dates":["managed_team"],"move":["managed_team"],"trash":["managed_team"],"bulk":["managed_team"],"boards_space":["all"],"boards_personal":["all"],"restore":["managed_team"],"export":["managed_team"],"tags":["all"],"frozen":["managed_team"],"directory":["all"],"automation":["all"],"wip_override":["managed_team"],"plan":["all"],"delegate":["all"],"manage_types":["all"]}' WHERE is_system=1 AND key='team_pm';
--> statement-breakpoint
-- Exact installer grants only. Preserve personal and administrator-created grants.
DELETE FROM access_grants
 WHERE subject_kind='everyone' AND profile_id='profile-member' AND created_by IS NULL
   AND ((id='grant-production-everyone' AND space_id='space-production')
     OR (id='grant-infrastructure-everyone' AND space_id='space-infrastructure'));
