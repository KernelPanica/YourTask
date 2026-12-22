-- Preserve the exact keys already stored in both pg_trgm indexes. For simple
-- ASCII and Russian text there are no accents to strip or sequences to compose.
-- Exclude Й/й (canonical decomposition) and fold Ё/ё before returning.
CREATE OR REPLACE FUNCTION yourtask_search_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT CASE
   WHEN value COLLATE "C" !~ '[^ -~А-ИК-Яа-ик-яёЁ№\n\r\t]' THEN replace(lower(value), 'ё', 'е')
   ELSE normalize(regexp_replace(normalize(replace(lower(value), 'ё', 'е'), NFD),
          U&'([a-z])[\0300-\036f]+', '\1', 'g'), NFC)
 END
$$;

-- Older connections can retain the previous inlined expression in relcache.
-- Reapply the existing statistics target to invalidate just these descriptors.
-- This takes ShareUpdateExclusive on the expression indexes, so normal reads
-- and writes continue. Neither index contents nor tuning values change.
DO $refresh$
DECLARE
  idx text;
  target integer;
BEGIN
  FOREACH idx IN ARRAY ARRAY['tickets_substring_search', 'comments_substring_search'] LOOP
    SELECT coalesce(attstattarget, -1) INTO STRICT target
      FROM pg_attribute
     WHERE attrelid = format('%I.%I', current_schema(), idx)::regclass AND attnum = 1;
    EXECUTE format('ALTER INDEX %I.%I ALTER COLUMN 1 SET STATISTICS %s', current_schema(), idx, target);
  END LOOP;
END
$refresh$;
