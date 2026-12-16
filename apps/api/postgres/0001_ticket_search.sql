-- TQL text search matches literal substrings, including inside words and ticket keys.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE FUNCTION yourtask_search_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT normalize(regexp_replace(normalize(replace(lower(value), 'ё', 'е'), NFD),
          U&'([a-z])[\0300-\036f]+', '\1', 'g'), NFC)
$$;
CREATE INDEX tickets_substring_search ON tickets USING gin
 (yourtask_search_text(key || ' ' || title || ' ' || description || ' ' || coalesce(legacy_number,'')) gin_trgm_ops);
CREATE INDEX comments_substring_search ON ticket_comments USING gin
 (yourtask_search_text(body) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE FUNCTION tql_contains(haystack text, needle text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT coalesce(strpos(replace(lower(haystack),'ё','е'),replace(lower(needle),'ё','е'))>0,false)
$$;
