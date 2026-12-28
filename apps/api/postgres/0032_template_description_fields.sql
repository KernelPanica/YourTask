-- NULL keeps the previous template behaviour. [] explicitly disables binding.
ALTER TABLE ticket_templates ADD COLUMN description_field_ids TEXT;
