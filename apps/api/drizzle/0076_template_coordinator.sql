-- Templates may select the author for the standard coordinator slot.
ALTER TABLE ticket_templates ADD COLUMN creator_as_coordinator INTEGER NOT NULL DEFAULT 0 CHECK (creator_as_coordinator IN (0,1));
--> statement-breakpoint
UPDATE ticket_templates SET creator_as_coordinator=1 WHERE type_id='type-build';
