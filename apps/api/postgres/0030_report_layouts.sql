ALTER TABLE saved_filters ADD COLUMN dashboard_widgets TEXT;
ALTER TABLE saved_filters ADD COLUMN dashboard_revision INTEGER NOT NULL DEFAULT 1;
