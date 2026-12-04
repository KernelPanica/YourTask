-- YT-28: admin-maintained process guidance, separate from personal tool onboarding.
CREATE TABLE process_hints (
  kind text NOT NULL CHECK (kind IN ('type', 'status', 'field')),
  target_id text NOT NULL,
  text_ru text NOT NULL,
  text_en text NOT NULL,
  regulation_url text,
  is_test integer NOT NULL DEFAULT 0,
  updated_by text NOT NULL REFERENCES users(id),
  updated_at integer NOT NULL,
  PRIMARY KEY (kind, target_id, is_test)
);
