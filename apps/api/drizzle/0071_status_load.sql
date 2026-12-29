ALTER TABLE scheme_statuses ADD COLUMN counts_load INTEGER CHECK (counts_load IN (0,1));
--> statement-breakpoint
ALTER TABLE scheme_statuses ADD COLUMN counts_person_limit INTEGER NOT NULL DEFAULT 1 CHECK (counts_person_limit IN (0,1));
--> statement-breakpoint
-- Preserve the previous exclusions once, independent of all later renames.
UPDATE scheme_statuses SET counts_load=0, counts_person_limit=0 WHERE lower(trim(name)) IN ('to research','done');
