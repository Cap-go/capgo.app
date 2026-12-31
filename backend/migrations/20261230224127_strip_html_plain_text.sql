-- A tag match requires '<'. Keep the original regexp for every possible match.
-- Replace in place so the existing function identity and grants survive.
CREATE OR REPLACE FUNCTION "public"."strip_html"("input" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
BEGIN
  IF strpos(input, '<') > 0 THEN
    RETURN btrim(regexp_replace(input, '<[^>]*>', '', 'g'));
  END IF;
  RETURN btrim(input);
END;
$$;
