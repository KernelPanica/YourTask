-- Match the expression in TQL for scalar and multi-valued directory IDs.
-- A missing field has no matching IDs, including inside negated conditions.
CREATE INDEX tickets_directory_ids_idx ON tickets USING gin (
  (coalesce(field_values::jsonb -> 'team', 'null'::jsonb)),
  (coalesce(field_values::jsonb -> 'involvedTeams', 'null'::jsonb)),
  (coalesce(field_values::jsonb -> 'stream', 'null'::jsonb))
);
