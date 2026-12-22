-- Membership changes must not replay the one-time transfer of management roles.
ALTER TABLE access_bootstrap ADD COLUMN managers_imported_at BIGINT;
