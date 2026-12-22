ALTER TABLE ticket_types ADD COLUMN activity_category TEXT
  CHECK (activity_category IS NULL OR activity_category IN ('task','story','bug','excluded'));
