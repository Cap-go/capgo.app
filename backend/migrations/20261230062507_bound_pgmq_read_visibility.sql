-- A volatile per-row cutoff makes the last partial batch scan every future
-- message. An uncorrelated subquery gives the vt index an upper bound per
-- read. Messages becoming due during the scan wait for the next read. Keep
-- the lease clock in the UPDATE so time spent claiming never shortens it.
DO $$
DECLARE
  definition text;
BEGIN
  -- Only patch the exact bodies installed by 20261215180000. A self-hosted
  -- extension may have since installed its own read implementation. Reuse
  -- the catalog definition to retain defaults, security mode and return shape.
  FOR definition IN
    SELECT pg_catalog.pg_get_functiondef(p.oid)
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid IN (
      pg_catalog.to_regprocedure('pgmq.read(text,integer,integer,jsonb)'),
      pg_catalog.to_regprocedure('pgmq.read(text,integer,integer)')
    )
      AND pg_catalog.pg_has_role(p.proowner, 'USAGE')
      AND p.proconfig @> ARRAY['search_path=""']
      AND pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r\n', E'\n')) IN (
        'acb9d2a0e8aade73a34a7fbae02b12dc', -- conditional, with headers
        '0d9b6c32b449479be38d6b19791e2742', -- conditional, without headers
        '38ca79276d662965a54a80e23226bc15'  -- legacy three-argument read
      )
  LOOP
    EXECUTE pg_catalog.replace(
      definition,
      'WHERE vt <= pg_catalog.clock_timestamp()',
      'WHERE vt <= (SELECT pg_catalog.clock_timestamp())'
    );
  END LOOP;
END;
$$;
