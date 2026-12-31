WITH RECURSIVE fk_edges AS MATERIALIZED (
  SELECT
    con.conname AS name,
    src.relname::text COLLATE "C" AS source_table,
    sa.attname AS source_column,
    dst.relname::text COLLATE "C" AS target_table,
    da.attname AS target_column,
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint AS uniq
      WHERE uniq.conrelid = con.conrelid
        AND uniq.contype IN ('u', 'p')
        AND uniq.conkey = con.conkey
    ) AS is_unique
  FROM pg_catalog.pg_constraint AS con
  JOIN pg_catalog.pg_class AS src ON src.oid = con.conrelid
  JOIN pg_catalog.pg_namespace AS sn ON sn.oid = src.relnamespace
  JOIN pg_catalog.pg_class AS dst ON dst.oid = con.confrelid
  JOIN pg_catalog.pg_namespace AS dn ON dn.oid = dst.relnamespace
  JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = src.oid AND sa.attnum = con.conkey[1]
  JOIN pg_catalog.pg_attribute AS da ON da.attrelid = dst.oid AND da.attnum = con.confkey[1]
  WHERE con.contype = 'f'
    AND sn.nspname = 'public'
    AND dn.nspname = 'public'
    AND cardinality(con.conkey) = 1
),
fk_adj AS MATERIALIZED (
  SELECT source_table AS a, target_table AS b FROM fk_edges
  UNION
  SELECT target_table AS a, source_table AS b FROM fk_edges
),
reachable_tables(relname) AS (
  SELECT DISTINCT t.relname COLLATE "C"
  FROM pg_catalog.unnest(:tableNames::text[]) AS t(relname)
  UNION
  SELECT adj.b
  FROM reachable_tables AS rt
  JOIN fk_adj AS adj ON adj.a = rt.relname
)
SELECT
  COALESCE((
    SELECT json_agg(json_build_object(
      'table_name', c.relname,
      'column_name', a.attname,
      'udt', t.typname
    ))
    FROM pg_catalog.pg_attribute AS a
    JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v')
      AND c.relname::text COLLATE "C" IN (SELECT relname FROM reachable_tables)
      AND a.attnum > 0
      AND NOT a.attisdropped
  ), '[]'::json) AS columns,
  COALESCE((
    SELECT json_agg(json_build_object(
      'name', e.name,
      'sourceTable', e.source_table,
      'sourceColumn', e.source_column,
      'targetTable', e.target_table,
      'targetColumn', e.target_column,
      'unique', e.is_unique
    ))
    FROM fk_edges AS e
    WHERE e.source_table IN (SELECT relname FROM reachable_tables)
      AND e.target_table IN (SELECT relname FROM reachable_tables)
  ), '[]'::json) AS foreign_keys,
  COALESCE((
    SELECT json_agg(json_build_object(
      'name', p.proname,
      'returns_set', p.proretset,
      'arg_count', p.pronargs,
      'default_count', p.pronargdefaults,
      'arg_names', p.proargnames,
      'arg_modes', p.proargmodes,
      'return_kind', ret.typtype,
      'arg_types', ARRAY(
        SELECT typ.typname::text
        FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS args(oid, ord)
        JOIN pg_catalog.pg_type AS typ ON typ.oid = args.oid
        ORDER BY args.ord
      )
    ))
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_type AS ret ON ret.oid = p.prorettype
    WHERE n.nspname = 'public'
      AND p.proname = ANY(:rpcNames::text[])
  ), '[]'::json) AS functions
