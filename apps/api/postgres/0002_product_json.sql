-- Typed repositories select these primitives explicitly; the client never rewrites JSON SQL.
-- Field paths are one-level application field keys, never arbitrary SQL expressions.
CREATE FUNCTION yourtask_json_value(document text, path text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT document::jsonb ->> substring(path FROM 3)
$$;
CREATE FUNCTION yourtask_json_each(document text, path text DEFAULT '$')
RETURNS TABLE(key bigint, value text)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 WITH selected AS (
  SELECT CASE WHEN path = '$' THEN document::jsonb
              ELSE document::jsonb -> substring(path FROM 3) END AS item
 ), expanded AS (
  SELECT CASE WHEN item IS NULL OR item = 'null'::jsonb THEN '[]'::jsonb
              WHEN jsonb_typeof(item) = 'array' THEN item
              ELSE jsonb_build_array(item) END AS items FROM selected
 )
 SELECT ordinal - 1, element #>> '{}' FROM expanded,
      jsonb_array_elements(items) WITH ORDINALITY AS entry(element, ordinal)
$$;
