-- After importing legacy space restrictions, freeze the exact product scopes once.
ALTER TABLE access_bootstrap ADD COLUMN key_scopes_imported_at BIGINT;
