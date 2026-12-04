-- Appending a ticket reads the final live root without sorting/materializing every root.
CREATE INDEX tickets_root_position_idx ON tickets (space_id, root_position DESC, number DESC)
WHERE deleted_at IS NULL;
