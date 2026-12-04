-- YT-25: absence is an ordinary ticket with a protected reason and no in-progress category.
INSERT OR IGNORE INTO ticket_fields (id, key, name, kind, is_system, created_at, updated_at)
VALUES ('field-absence-reason', 'absence_reason', 'Причина отсутствия', 'text', 1, 1795210000000, 1795210000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_types (id, key, name, color, icon, rollups, outcomes, is_system, created_at, updated_at)
VALUES ('type-absence', 'Absence', 'Отсутствие', '#6485C2', 'CalendarBlank', '{"status":false,"progress":"none","progressByEstimate":false,"dates":false,"estimates":false}', '[{"key":"done","label":"Завершено"},{"key":"cancelled","label":"Отменено"}]', 1, 1795210000000, 1795210000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
VALUES ('type-absence', 'field-absence-reason', 0)
--> statement-breakpoint
INSERT OR IGNORE INTO status_schemes (id, type_id, space_id, strict_order, created_at, updated_at)
VALUES ('scheme-absence', 'type-absence', NULL, 0, 1795210000000, 1795210000000)
--> statement-breakpoint
INSERT OR IGNORE INTO scheme_statuses (id, scheme_id, name, category, waiting, outcomes, requirements, responsible_roles, freeze_requirements, position)
VALUES ('status-absence-planned', 'scheme-absence', 'Запланировано', 'queue', 0, '[]', '[]', '[]', 0, 0),
       ('status-absence-done', 'scheme-absence', 'Завершено', 'done', 0, '["done","cancelled"]', '[]', '[]', 0, 1)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_templates (id, type_id, name, description, checklist, field_values, position, is_system, is_test, created_at, updated_at)
VALUES ('template-absence', 'type-absence', 'Отсутствие', '', '[]', '{}', 0, 1, 0, 1795210000000, 1795210000000)
