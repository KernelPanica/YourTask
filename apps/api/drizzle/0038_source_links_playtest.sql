CREATE TABLE ticket_source_links (
 ticket_id text NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('gitea', 'perforce')),
 url text NOT NULL,
 comment_id text NOT NULL REFERENCES ticket_comments(id) ON DELETE CASCADE,
 PRIMARY KEY(ticket_id, provider, url)
);
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_types (id, key, name, color, icon, rollups, outcomes, is_system, is_test, created_at, updated_at)
SELECT 'type-playtest-bug', 'playtest_bug', 'Баг-репорт плейтеста', color, icon, rollups, outcomes, 1, 0, 1795300000000, 1795300000000 FROM ticket_types WHERE id = 'type-bug';
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields SELECT 'type-playtest-bug', field_id, position FROM ticket_type_fields WHERE type_id = 'type-bug';
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_templates (id, type_id, name, description, checklist, field_values, position, is_system, is_test, created_at, updated_at)
SELECT 'template-playtest-bug', 'type-playtest-bug', 'Баг-репорт плейтеста', description, checklist, field_values, 0, 1, 0, 1795300000000, 1795300000000 FROM ticket_templates WHERE id = 'template-bug';
--> statement-breakpoint
INSERT OR IGNORE INTO status_schemes (id, type_id, space_id, strict_order, wip_limit, created_at, updated_at)
SELECT 'scheme-playtest-bug', 'type-playtest-bug', NULL, strict_order, wip_limit, 1795300000000, 1795300000000 FROM status_schemes WHERE id = 'scheme-bug';
--> statement-breakpoint
INSERT OR IGNORE INTO scheme_statuses (id, scheme_id, name, category, waiting, outcomes, requirements, responsible_roles, freeze_requirements, position)
SELECT 'status-playtest-bug-' || row_number() OVER (ORDER BY position, id), 'scheme-playtest-bug', name, category, waiting, outcomes, requirements, responsible_roles, freeze_requirements, position FROM scheme_statuses WHERE scheme_id = 'scheme-bug';
