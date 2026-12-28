-- Product journals are scoped by the existing Task space. No seeds, keys or
-- permissions are created. Stages link existing work by immutable ticket ID.
CREATE TABLE tracked_products (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id),
  name TEXT NOT NULL, metric TEXT NOT NULL, unit TEXT NOT NULL,
  target TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE INDEX tracked_products_space ON tracked_products(space_id);
--> statement-breakpoint
CREATE TABLE product_stages (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES tracked_products(id),
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('stage','release')),
  -- Keep the opaque binding when a ticket is purged, so it can never become public.
  ticket_id TEXT,
  created_at BIGINT NOT NULL, created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(product_id,ticket_id),
  UNIQUE(product_id,id)
);
--> statement-breakpoint
CREATE TABLE product_sources (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES tracked_products(id),
  stage_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('git','sale','custom')),
  mode TEXT NOT NULL CHECK(mode IN ('note','set','add')),
  secret_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','revoked')),
  owner_id TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  FOREIGN KEY(product_id,stage_id) REFERENCES product_stages(product_id,id),
  UNIQUE(product_id,id)
);
--> statement-breakpoint
CREATE TABLE product_entries (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES tracked_products(id),
  stage_id TEXT,
  source_id TEXT,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  delivery_scope TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  body TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('note','set','add','release')),
  amount TEXT,
  occurred_at BIGINT NOT NULL, received_at BIGINT NOT NULL,
  sequence INTEGER NOT NULL,
  UNIQUE(product_id,delivery_scope,event_id),
  UNIQUE(product_id,sequence),
  FOREIGN KEY(product_id,stage_id) REFERENCES product_stages(product_id,id),
  FOREIGN KEY(product_id,source_id) REFERENCES product_sources(product_id,id)
);
--> statement-breakpoint
CREATE INDEX product_entries_order ON product_entries(product_id,occurred_at,sequence);
