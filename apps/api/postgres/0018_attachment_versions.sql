-- Original rows remain version 1. Binary versions share the normal storage,
-- backup, recovery, purge, space-transfer and quota accounting paths.
ALTER TABLE attachments ADD COLUMN version_of TEXT REFERENCES attachments(id) ON DELETE CASCADE;
ALTER TABLE attachments ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE attachments ADD COLUMN purpose TEXT;
CREATE UNIQUE INDEX attachment_revision_idx ON attachments (version_of, revision) WHERE version_of IS NOT NULL;
ALTER TABLE attachment_uploads ADD COLUMN replaces_id TEXT;
ALTER TABLE attachment_uploads ADD COLUMN previous_revision INTEGER;
ALTER TABLE attachment_uploads ADD COLUMN purpose TEXT;
ALTER TABLE ticket_web_links ADD COLUMN purpose TEXT;
ALTER TABLE ticket_type_fields ADD COLUMN document_purpose INTEGER NOT NULL DEFAULT 0 CHECK (document_purpose IN (0,1));
