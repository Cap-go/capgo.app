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
      AND a.attnum > 0
      AND NOT a.attisdropped
  ), '[]'::json) AS columns,
  COALESCE((
    SELECT json_agg(json_build_object(
      'name', con.conname,
      'sourceTable', src.relname,
      'sourceColumn', sa.attname,
      'targetTable', dst.relname,
      'targetColumn', da.attname,
      'unique', EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint AS uniq
        WHERE uniq.conrelid = con.conrelid
          AND uniq.contype IN ('u', 'p')
          AND uniq.conkey = con.conkey
      )
    ))
    FROM pg_catalog.pg_constraint AS con
    JOIN pg_catalog.pg_class AS src ON src.oid = con.conrelid
    JOIN pg_catalog.pg_namespace AS sn ON sn.oid = src.relnamespace
    JOIN pg_catalog.pg_class AS dst ON dst.oid = con.confrelid
    JOIN pg_catalog.pg_namespace AS dn ON dn.oid = dst.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS sk(attnum, ord) ON true
    JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = src.oid AND sa.attnum = sk.attnum
    JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS dk(attnum, ord) ON dk.ord = sk.ord
    JOIN pg_catalog.pg_attribute AS da ON da.attrelid = dst.oid AND da.attnum = dk.attnum
    WHERE con.contype = 'f'
      AND sn.nspname = 'public'
      AND dn.nspname = 'public'
      AND cardinality(con.conkey) = 1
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
