INSERT OR IGNORE INTO ticket_fields (id, key, name, kind, multiple, dimension_id, is_system, created_at, updated_at)
VALUES ('field-involved-teams', 'involvedTeams', 'Участвующие команды', 'dimension', 1, 'dimension-team', 1, 1795200000000, 1795200000000),
       ('field-coordinator', 'coordinator', 'Координатор', 'person', 0, NULL, 1, 1795200000000, 1795200000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_types (id, key, name, color, icon, rollups, is_system, created_at, updated_at)
VALUES ('type-build', 'build', 'Билд', '#D6A62C', 'Package', '{"status":true,"progress":"children","progressByEstimate":false,"dates":false,"estimates":true}', 1, 1795200000000, 1795200000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
SELECT t.id, f.id, COALESCE((SELECT MAX(tf.position) + 1 FROM ticket_type_fields tf WHERE tf.type_id = t.id), 0) + CASE f.key WHEN 'coordinator' THEN 0 ELSE 1 END
FROM ticket_types t CROSS JOIN ticket_fields f WHERE f.key IN ('coordinator', 'involvedTeams')
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
VALUES ('type-build', 'field-team', 2), ('type-build', 'field-stream', 3), ('type-build', 'field-due-date', 4)
--> statement-breakpoint
INSERT OR IGNORE INTO status_schemes (id, type_id, space_id, strict_order, created_at, updated_at)
VALUES ('scheme-build', 'type-build', NULL, 0, 1795200000000, 1795200000000)
--> statement-breakpoint
INSERT OR IGNORE INTO scheme_statuses (id, scheme_id, name, category, waiting, outcomes, requirements, responsible_roles, freeze_requirements, position)
VALUES ('status-build-backlog', 'scheme-build', 'Backlog', 'queue', 0, '[]', '[]', '[]', 0, 0),
       ('status-build-creation', 'scheme-build', 'Creation', 'in_progress', 0, '[]', '[]', '[]', 0, 1),
       ('status-build-done', 'scheme-build', 'Done', 'done', 0, '["done","cancelled"]', '[]', '[]', 0, 2)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_templates (id, type_id, name, description, checklist, field_values, position, is_system, is_test, created_at, updated_at)
VALUES ('template-build', 'type-build', 'Билд плейтеста', '## Билд плейтеста

Цель и состав билда.', '["Сборка","Смоук-тест","Выкладка","Рассылка тестерам"]', '{}', 0, 1, 0, 1795200000000, 1795200000000)
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tickets_coordinator_idx ON tickets (field_values ->> '$.coordinator')
WHERE deleted_at IS NULL AND field_values ->> '$.team' IS NULL
