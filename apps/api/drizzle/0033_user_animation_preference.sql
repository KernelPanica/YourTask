ALTER TABLE users ADD COLUMN animations_enabled INTEGER NOT NULL DEFAULT 1 CHECK (animations_enabled IN (0, 1));
