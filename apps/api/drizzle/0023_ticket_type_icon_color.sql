-- A null foreground preserves automatic contrast for all existing ticket types.
ALTER TABLE ticket_types ADD COLUMN icon_color TEXT;
