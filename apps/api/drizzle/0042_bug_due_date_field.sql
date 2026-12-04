-- Both starter Bug workflows already require a due date for Discovery.
-- Keep that rule editable and allow a space template to copy the workflows.
INSERT OR IGNORE INTO ticket_type_fields (type_id, field_id, position)
SELECT type.id, 'field-due-date',
  (SELECT COALESCE(MAX(position), -1) + 1 FROM ticket_type_fields WHERE type_id = type.id)
FROM ticket_types AS type
WHERE type.id IN ('type-bug', 'type-playtest-bug')
  AND EXISTS (
    SELECT 1
    FROM status_schemes AS scheme
    JOIN scheme_statuses AS status ON status.scheme_id = scheme.id,
         json_each(status.requirements) AS requirement
    WHERE scheme.type_id = type.id
      AND json_extract(requirement.value, '$.kind') = 'field'
      AND json_extract(requirement.value, '$.fieldKey') = 'due_date'
  );
