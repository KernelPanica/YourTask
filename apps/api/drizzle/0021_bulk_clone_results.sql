-- Atomic bulk clone retries retain every created root key.
ALTER TABLE ticket_operations ADD COLUMN result_keys text;
