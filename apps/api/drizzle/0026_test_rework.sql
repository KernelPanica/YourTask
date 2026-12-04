CREATE TABLE ticket_rework (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  owner_id TEXT REFERENCES users(id),
  feature_id TEXT REFERENCES tickets(id),
  found_in TEXT CHECK(found_in IN ('test', 'after_done')),
  decision TEXT CHECK(decision IN ('before_acceptance', 'later', 'wont_fix')),
  fix_state TEXT NOT NULL DEFAULT 'waiting_fix' CHECK(fix_state IN ('waiting_fix', 'waiting_review')),
  rework_rounds INTEGER NOT NULL DEFAULT 0 CHECK(rework_rounds >= 0)
);
--> statement-breakpoint
CREATE INDEX ticket_rework_feature_idx ON ticket_rework(feature_id);
