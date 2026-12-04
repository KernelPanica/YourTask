-- YT-22: complete entry rules for untouched built-in schemes.
INSERT OR IGNORE INTO ticket_fields (id, key, name, kind, is_system, created_at, updated_at) VALUES
  ('field-feature-goal', 'feature_goal', 'Цель фичи', 'text', 0, 1795180000000, 1795180000000),
  ('field-work-scope', 'work_scope', 'Состав работ', 'text', 0, 1795180000000, 1795180000000),
  ('field-specification', 'specification', 'Ссылка на ТЗ', 'text', 0, 1795180000000, 1795180000000),
  ('field-technical-specification', 'technical_specification', 'Ссылка на ТДД', 'text', 0, 1795180000000, 1795180000000),
  ('field-test-required', 'test_required', 'Требуется тестирование', 'list', 0, 1795180000000, 1795180000000),
  ('field-bug-decision', 'bug_decision', 'Решение по багу', 'list', 0, 1795180000000, 1795180000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_field_options (id, field_id, label, position)
SELECT 'field-test-required-yes', id, 'Да', 0 FROM ticket_fields WHERE id = 'field-test-required'
UNION ALL
SELECT 'field-test-required-no', id, 'Нет', 1 FROM ticket_fields WHERE id = 'field-test-required'
UNION ALL
SELECT 'field-bug-decision-before', id, 'До приёмки', 0 FROM ticket_fields WHERE id = 'field-bug-decision'
UNION ALL
SELECT 'field-bug-decision-later', id, 'Позже', 1 FROM ticket_fields WHERE id = 'field-bug-decision'
UNION ALL
SELECT 'field-bug-decision-wont-fix', id, 'Не исправляем', 2 FROM ticket_fields WHERE id = 'field-bug-decision'
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
SELECT 'type-story', id,
  (SELECT COALESCE(MAX(position), -1) + 1 FROM ticket_type_fields WHERE type_id = 'type-story') +
  CASE key WHEN 'feature_goal' THEN 0 WHEN 'work_scope' THEN 1 WHEN 'specification' THEN 2
    WHEN 'technical_specification' THEN 3 ELSE 4 END
FROM ticket_fields
WHERE key IN ('feature_goal', 'work_scope', 'specification', 'technical_specification', 'test_required')
  AND EXISTS (SELECT 1 FROM status_schemes WHERE id = 'scheme-story' AND updated_at = 1794970000000)
--> statement-breakpoint
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
SELECT 'type-bug', id, (SELECT COALESCE(MAX(position), -1) + 1 FROM ticket_type_fields WHERE type_id = 'type-bug')
FROM ticket_fields WHERE key = 'bug_decision' AND EXISTS (SELECT 1 FROM ticket_types WHERE id = 'type-bug')
--> statement-breakpoint
UPDATE scheme_statuses
SET requirements = CASE id
  WHEN 'status-story-discovery' THEN json_insert(requirements, '$[#]', json('{"kind":"goal_or_milestone"}'))
  WHEN 'status-story-discovery-done' THEN
    '[{"kind":"field","fieldKey":"feature_goal"},{"kind":"description"},{"kind":"field","fieldKey":"specification"},{"kind":"field","fieldKey":"technical_specification"},{"kind":"field","fieldKey":"work_scope"},{"kind":"checklist_present"}]'
  WHEN 'status-story-creation-done' THEN '[{"kind":"tester_if_required"}]'
  WHEN 'status-story-done' THEN '[{"kind":"no_blocking_bugs"},{"kind":"checklist_done"},{"kind":"comment","role":"tester"}]'
  WHEN 'status-bug-to-do' THEN '[{"kind":"bug_report"},{"kind":"people","role":"assignees"}]'
  WHEN 'status-bug-test' THEN json_insert(requirements, '$[#]', json('{"kind":"comment","role":"assignees"}'))
  WHEN 'status-bug-done' THEN '[{"kind":"comment","role":"tester","outcome":"fixed"}]'
  ELSE requirements
END
WHERE scheme_id IN (
  SELECT id FROM status_schemes WHERE id IN ('scheme-story', 'scheme-bug') AND updated_at = 1794970000000
)
