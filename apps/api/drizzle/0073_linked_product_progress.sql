ALTER TABLE tracked_products ADD COLUMN progress_mode TEXT NOT NULL DEFAULT 'metric' CHECK (progress_mode IN ('metric', 'linked_work'));
