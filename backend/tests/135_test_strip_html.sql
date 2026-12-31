BEGIN;
SELECT plan(2);

-- Compare with the original expression, including malformed tags and whitespace.
WITH pieces(x) AS (
  VALUES (NULL::text), (''), (' '), (E'\t\n'), ('é🌱'), ('&lt;'), ('<'), ('>'),
         ('<b>'), ('</b>'), ('<a href="x">'), ('<!--x-->'), (' a > b '), (' x '),
         (E'<a\nb>'), ('<>'), ('<<b>>')
), samples AS (
  SELECT a.x || b.x || c.x AS value FROM pieces a CROSS JOIN pieces b CROSS JOIN pieces c
)
SELECT is(
  (SELECT count(*) FROM samples
   WHERE public.strip_html(value) IS DISTINCT FROM btrim(regexp_replace(value, '<[^>]*>', '', 'g'))),
  0::bigint, 'strip_html preserves the original expression across all combinations'
);

SELECT is(public.strip_html('  https://example.com/' || repeat('x', 8192) || '  '),
          'https://example.com/' || repeat('x', 8192), 'long URLs retain all content');

SELECT * FROM finish();
ROLLBACK;
