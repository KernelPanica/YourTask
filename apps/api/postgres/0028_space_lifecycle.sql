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
-- arg0: owning ID column; arg1: direct (default), board, scheme, sprint or product.
CREATE FUNCTION yourtask_active_space_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE resource TEXT; owning_space TEXT; payloads JSONB;
BEGIN
 IF TG_OP='UPDATE' THEN payloads=jsonb_build_array(to_jsonb(OLD),to_jsonb(NEW));
 ELSIF TG_OP='DELETE' THEN payloads=jsonb_build_array(to_jsonb(OLD));
 ELSE payloads=jsonb_build_array(to_jsonb(NEW)); END IF;
 FOR resource IN SELECT value->>TG_ARGV[0] FROM jsonb_array_elements(payloads) LOOP
  owning_space=resource;
  IF TG_ARGV[1]='board' THEN SELECT space_id INTO owning_space FROM boards WHERE id=resource;
  ELSIF TG_ARGV[1]='scheme' THEN SELECT space_id INTO owning_space FROM status_schemes WHERE id=resource;
  ELSIF TG_ARGV[1]='product' THEN SELECT space_id INTO owning_space FROM tracked_products WHERE id=resource;
  ELSIF TG_ARGV[1]='filter' THEN SELECT b.space_id INTO owning_space FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id WHERE c.id=resource;
  ELSIF TG_ARGV[1]='stage' THEN SELECT p.space_id INTO owning_space FROM product_stages ps JOIN tracked_products p ON p.id=ps.product_id WHERE ps.id=resource;
  ELSIF TG_ARGV[1]='sprint' THEN SELECT b.space_id INTO owning_space FROM board_sprints sp JOIN boards b ON b.id=sp.board_id WHERE sp.id=resource; END IF;
  PERFORM 1 FROM spaces WHERE id=owning_space FOR SHARE;
  IF EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=owning_space AND deleted_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Space is deleted; restore it before active use' USING ERRCODE='23514';
  END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tickets_active_space BEFORE INSERT OR UPDATE OR DELETE ON tickets FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER boards_active_space BEFORE INSERT OR UPDATE OR DELETE ON boards FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER saved_filters_active_space BEFORE INSERT OR UPDATE OR DELETE ON saved_filters FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER status_schemes_active_space BEFORE INSERT OR UPDATE OR DELETE ON status_schemes FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER access_grants_active_space BEFORE INSERT OR UPDATE ON access_grants FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER board_templates_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_templates FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER space_template_instances_active_space BEFORE INSERT OR UPDATE OR DELETE ON space_template_instances FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER space_template_installs_active_space BEFORE INSERT OR UPDATE OR DELETE ON space_template_installs FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER pinned_links_active_space BEFORE INSERT OR UPDATE OR DELETE ON pinned_links FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER automation_rules_active_space BEFORE INSERT OR UPDATE OR DELETE ON automation_rules FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER automation_schedules_active_space BEFORE INSERT OR UPDATE OR DELETE ON automation_schedules FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER space_milestones_active_space BEFORE INSERT OR UPDATE OR DELETE ON space_milestones FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER access_profiles_active_space BEFORE INSERT OR UPDATE OR DELETE ON access_profiles FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('home_space_id','direct');
--> statement-breakpoint
CREATE TRIGGER tracked_products_active_space BEFORE INSERT OR UPDATE OR DELETE ON tracked_products FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER estimate_converter_entries_active_space BEFORE INSERT OR UPDATE OR DELETE ON estimate_converter_entries FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('space_id','direct');
--> statement-breakpoint
CREATE TRIGGER board_prefs_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_prefs FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_ranks_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_ranks FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_template_instances_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_template_instances FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_sprints_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_sprints FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_filter_catalog_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_filter_catalog FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('origin_board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_filter_attachments_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_filter_attachments FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_hierarchy_views_active_space BEFORE INSERT OR UPDATE OR DELETE ON board_hierarchy_views FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER scheme_statuses_active_space BEFORE INSERT OR UPDATE OR DELETE ON scheme_statuses FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('scheme_id','scheme');
--> statement-breakpoint
CREATE TRIGGER sprint_tickets_active_space BEFORE INSERT OR UPDATE OR DELETE ON sprint_tickets FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('sprint_id','sprint');
--> statement-breakpoint
CREATE TRIGGER sprint_closing_tickets_active_space BEFORE INSERT OR UPDATE OR DELETE ON sprint_closing_tickets FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('sprint_id','sprint');
--> statement-breakpoint
CREATE TRIGGER product_stages_active_space BEFORE INSERT OR UPDATE OR DELETE ON product_stages FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('product_id','product');
--> statement-breakpoint
CREATE TRIGGER product_sources_active_space BEFORE INSERT OR UPDATE OR DELETE ON product_sources FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('product_id','product');
--> statement-breakpoint
CREATE TRIGGER product_entries_active_space BEFORE INSERT OR UPDATE OR DELETE ON product_entries FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('product_id','product');
--> statement-breakpoint
CREATE TRIGGER product_releases_active_space BEFORE INSERT OR UPDATE OR DELETE ON product_releases FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('product_id','product');
--> statement-breakpoint
CREATE TRIGGER product_release_changes_active_space BEFORE INSERT OR UPDATE OR DELETE ON product_release_changes FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('stage_id','stage');
--> statement-breakpoint
CREATE TRIGGER pinned_links_board_active BEFORE INSERT OR UPDATE OR DELETE ON pinned_links FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('board_id','board');
--> statement-breakpoint
CREATE TRIGGER board_filter_origin_active BEFORE INSERT OR UPDATE ON board_filter_attachments FOR EACH ROW EXECUTE FUNCTION yourtask_active_space_guard('filter_id','filter');
--> statement-breakpoint
CREATE FUNCTION yourtask_retained_space_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM space_lifecycle WHERE space_id=OLD.id) THEN
  RAISE EXCEPTION 'Retained space metadata cannot be physically purged here' USING ERRCODE='23514';
 END IF;
 RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER spaces_retained_metadata BEFORE DELETE ON spaces FOR EACH ROW EXECUTE FUNCTION yourtask_retained_space_guard();
