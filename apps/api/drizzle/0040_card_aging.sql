ALTER TABLE spaces ADD COLUMN aging_days INTEGER CHECK (aging_days IS NULL OR (aging_days > 0 AND aging_days <= 104249991));
--> statement-breakpoint
ALTER TABLE spaces ADD COLUMN waiting_aging_days INTEGER CHECK (waiting_aging_days IS NULL OR (waiting_aging_days > 0 AND waiting_aging_days <= 104249991));
