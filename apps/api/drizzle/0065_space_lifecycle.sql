-- Reversible metadata tombstones only. No existing data or retention policy changes.
CREATE TABLE space_lifecycle (
 space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(id),
 deleted_at BIGINT,
 deleted_by TEXT REFERENCES users(id),
 reason TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,
 dependencies TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE space_lifecycle_plans (
 id TEXT PRIMARY KEY NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id),
 space_id TEXT NOT NULL REFERENCES spaces(id),
 kind TEXT NOT NULL CHECK(kind IN ('delete','restore')),
 state TEXT NOT NULL CHECK(state IN ('planned','applied','cancelled')),
 payload TEXT NOT NULL,
 proof TEXT NOT NULL,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX space_lifecycle_plans_actor_idx ON space_lifecycle_plans(actor_id,created_at);
--> statement-breakpoint
CREATE TABLE space_lifecycle_events (
 id TEXT PRIMARY KEY NOT NULL,
 space_id TEXT NOT NULL REFERENCES spaces(id),
 plan_id TEXT NOT NULL UNIQUE REFERENCES space_lifecycle_plans(id),
 actor_id TEXT NOT NULL REFERENCES users(id),
 at BIGINT NOT NULL,
 action TEXT NOT NULL,
 detail TEXT NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER tickets_active_space_insert BEFORE INSERT ON tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER tickets_active_space_update BEFORE UPDATE ON tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER tickets_active_space_delete BEFORE DELETE ON tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER boards_active_space_insert BEFORE INSERT ON boards
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER boards_active_space_update BEFORE UPDATE ON boards
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER boards_active_space_delete BEFORE DELETE ON boards
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER saved_filters_active_space_insert BEFORE INSERT ON saved_filters
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER saved_filters_active_space_update BEFORE UPDATE ON saved_filters
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER saved_filters_active_space_delete BEFORE DELETE ON saved_filters
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER status_schemes_active_space_insert BEFORE INSERT ON status_schemes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER status_schemes_active_space_update BEFORE UPDATE ON status_schemes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER status_schemes_active_space_delete BEFORE DELETE ON status_schemes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER access_grants_active_space_insert BEFORE INSERT ON access_grants
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER access_grants_active_space_update BEFORE UPDATE ON access_grants
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_templates_active_space_insert BEFORE INSERT ON board_templates
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_templates_active_space_update BEFORE UPDATE ON board_templates
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_templates_active_space_delete BEFORE DELETE ON board_templates
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_instances_active_space_insert BEFORE INSERT ON space_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_instances_active_space_update BEFORE UPDATE ON space_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_instances_active_space_delete BEFORE DELETE ON space_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_installs_active_space_insert BEFORE INSERT ON space_template_installs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_installs_active_space_update BEFORE UPDATE ON space_template_installs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_template_installs_active_space_delete BEFORE DELETE ON space_template_installs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_active_space_insert BEFORE INSERT ON pinned_links
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_active_space_update BEFORE UPDATE ON pinned_links
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_active_space_delete BEFORE DELETE ON pinned_links
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_rules_active_space_insert BEFORE INSERT ON automation_rules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_rules_active_space_update BEFORE UPDATE ON automation_rules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_rules_active_space_delete BEFORE DELETE ON automation_rules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_schedules_active_space_insert BEFORE INSERT ON automation_schedules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_schedules_active_space_update BEFORE UPDATE ON automation_schedules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER automation_schedules_active_space_delete BEFORE DELETE ON automation_schedules
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_milestones_active_space_insert BEFORE INSERT ON space_milestones
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_milestones_active_space_update BEFORE UPDATE ON space_milestones
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER space_milestones_active_space_delete BEFORE DELETE ON space_milestones
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER access_profiles_active_space_insert BEFORE INSERT ON access_profiles
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.home_space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER access_profiles_active_space_update BEFORE UPDATE ON access_profiles
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.home_space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.home_space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER access_profiles_active_space_delete BEFORE DELETE ON access_profiles
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.home_space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER tracked_products_active_space_insert BEFORE INSERT ON tracked_products
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER tracked_products_active_space_update BEFORE UPDATE ON tracked_products
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER tracked_products_active_space_delete BEFORE DELETE ON tracked_products
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER estimate_converter_entries_active_space_insert BEFORE INSERT ON estimate_converter_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER estimate_converter_entries_active_space_update BEFORE UPDATE ON estimate_converter_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=NEW.space_id AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER estimate_converter_entries_active_space_delete BEFORE DELETE ON estimate_converter_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.space_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_prefs_active_space_insert BEFORE INSERT ON board_prefs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_prefs_active_space_update BEFORE UPDATE ON board_prefs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_prefs_active_space_delete BEFORE DELETE ON board_prefs
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_ranks_active_space_insert BEFORE INSERT ON board_ranks
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_ranks_active_space_update BEFORE UPDATE ON board_ranks
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_ranks_active_space_delete BEFORE DELETE ON board_ranks
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_template_instances_active_space_insert BEFORE INSERT ON board_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_template_instances_active_space_update BEFORE UPDATE ON board_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_template_instances_active_space_delete BEFORE DELETE ON board_template_instances
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_sprints_active_space_insert BEFORE INSERT ON board_sprints
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_sprints_active_space_update BEFORE UPDATE ON board_sprints
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_sprints_active_space_delete BEFORE DELETE ON board_sprints
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_catalog_active_space_insert BEFORE INSERT ON board_filter_catalog
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.origin_board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_catalog_active_space_update BEFORE UPDATE ON board_filter_catalog
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.origin_board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.origin_board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_catalog_active_space_delete BEFORE DELETE ON board_filter_catalog
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.origin_board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_attachments_active_space_insert BEFORE INSERT ON board_filter_attachments
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_attachments_active_space_update BEFORE UPDATE ON board_filter_attachments
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_attachments_active_space_delete BEFORE DELETE ON board_filter_attachments
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_hierarchy_views_active_space_insert BEFORE INSERT ON board_hierarchy_views
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_hierarchy_views_active_space_update BEFORE UPDATE ON board_hierarchy_views
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=NEW.board_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_hierarchy_views_active_space_delete BEFORE DELETE ON board_hierarchy_views
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM boards WHERE id=OLD.board_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER scheme_statuses_active_space_insert BEFORE INSERT ON scheme_statuses
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM status_schemes WHERE id=NEW.scheme_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER scheme_statuses_active_space_update BEFORE UPDATE ON scheme_statuses
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM status_schemes WHERE id=NEW.scheme_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM status_schemes WHERE id=OLD.scheme_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER scheme_statuses_active_space_delete BEFORE DELETE ON scheme_statuses
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM status_schemes WHERE id=OLD.scheme_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_tickets_active_space_insert BEFORE INSERT ON sprint_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=NEW.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_tickets_active_space_update BEFORE UPDATE ON sprint_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=NEW.sprint_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=OLD.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_tickets_active_space_delete BEFORE DELETE ON sprint_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=OLD.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_closing_tickets_active_space_insert BEFORE INSERT ON sprint_closing_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=NEW.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_closing_tickets_active_space_update BEFORE UPDATE ON sprint_closing_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=NEW.sprint_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=OLD.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER sprint_closing_tickets_active_space_delete BEFORE DELETE ON sprint_closing_tickets
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT b.space_id FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=OLD.sprint_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_stages_active_space_insert BEFORE INSERT ON product_stages
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_stages_active_space_update BEFORE UPDATE ON product_stages
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_stages_active_space_delete BEFORE DELETE ON product_stages
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_sources_active_space_insert BEFORE INSERT ON product_sources
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_sources_active_space_update BEFORE UPDATE ON product_sources
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_sources_active_space_delete BEFORE DELETE ON product_sources
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_entries_active_space_insert BEFORE INSERT ON product_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_entries_active_space_update BEFORE UPDATE ON product_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_entries_active_space_delete BEFORE DELETE ON product_entries
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_releases_active_space_insert BEFORE INSERT ON product_releases
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_releases_active_space_update BEFORE UPDATE ON product_releases
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=NEW.product_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_releases_active_space_delete BEFORE DELETE ON product_releases
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT space_id FROM tracked_products WHERE id=OLD.product_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_release_changes_active_space_insert BEFORE INSERT ON product_release_changes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT p.space_id FROM product_stages ps JOIN tracked_products p ON p.id=ps.product_id WHERE ps.id=NEW.stage_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_release_changes_active_space_update BEFORE UPDATE ON product_release_changes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT p.space_id FROM product_stages ps JOIN tracked_products p ON p.id=ps.product_id WHERE ps.id=NEW.stage_id) AND deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT p.space_id FROM product_stages ps JOIN tracked_products p ON p.id=ps.product_id WHERE ps.id=OLD.stage_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER product_release_changes_active_space_delete BEFORE DELETE ON product_release_changes
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=(SELECT p.space_id FROM product_stages ps JOIN tracked_products p ON p.id=ps.product_id WHERE ps.id=OLD.stage_id) AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_board_active_insert BEFORE INSERT ON pinned_links WHEN EXISTS(SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=NEW.board_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_board_active_update BEFORE UPDATE ON pinned_links WHEN EXISTS(SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=NEW.board_id AND sl.deleted_at IS NOT NULL) OR EXISTS(SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=OLD.board_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER pinned_links_board_active_delete BEFORE DELETE ON pinned_links WHEN EXISTS(SELECT 1 FROM boards b JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE b.id=OLD.board_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_origin_active_insert BEFORE INSERT ON board_filter_attachments WHEN EXISTS(SELECT 1 FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE c.id=NEW.filter_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER board_filter_origin_active_update BEFORE UPDATE ON board_filter_attachments WHEN EXISTS(SELECT 1 FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE c.id=NEW.filter_id AND sl.deleted_at IS NOT NULL) OR EXISTS(SELECT 1 FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id JOIN space_lifecycle sl ON sl.space_id=b.space_id WHERE c.id=OLD.filter_id AND sl.deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Space is deleted; restore it before active use'); END;
--> statement-breakpoint
CREATE TRIGGER spaces_retained_metadata BEFORE DELETE ON spaces
WHEN EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.id)
BEGIN SELECT RAISE(ABORT, 'Retained space metadata cannot be physically purged here'); END;
