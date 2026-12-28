-- Confirmed stages form a one-way chain. Each row points only to an
-- already published stage in the same product. No historical ticket rewrite.
CREATE TABLE product_releases (
  stage_id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL,
  previous_id TEXT,
  plan_type_id TEXT NOT NULL,
  confirmed_at BIGINT NOT NULL,
  confirmed_by TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  entry_id TEXT NOT NULL REFERENCES product_entries(id),
  UNIQUE (product_id,stage_id),
  UNIQUE (product_id,entry_id),
  FOREIGN KEY(product_id,stage_id) REFERENCES product_stages(product_id,id),
  FOREIGN KEY(product_id,previous_id) REFERENCES product_releases(product_id,stage_id),
  CHECK (stage_id<>previous_id)
);
--> statement-breakpoint
-- Opaque IDs remain for the delta if a card is purged. Only current, readable
-- tickets are ever hydrated. Titles, assignees and content are not copied.
CREATE TABLE product_release_changes (
  stage_id TEXT NOT NULL REFERENCES product_releases(stage_id),
  ticket_id TEXT NOT NULL,
  ticket_version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('include','update','exclude')),
  PRIMARY KEY(stage_id,ticket_id)
);
--> statement-breakpoint
CREATE INDEX product_release_ticket ON product_release_changes(ticket_id,stage_id);
