ALTER TABLE saved_filters ADD COLUMN dashboard_widgets TEXT;
--> statement-breakpoint
ALTER TABLE saved_filters ADD COLUMN dashboard_revision INTEGER NOT NULL DEFAULT 1;
