BEGIN;

SELECT plan(2);

SELECT has_index(
    'public',
    'app_versions',
    'idx_app_versions_unfinished_upload',
    ARRAY['app_id'],
    'Delta GC can probe unfinished uploads by app'
);

SELECT is(
    (
        SELECT pg_catalog.pg_get_expr(i.indpred, i.indrelid)
        FROM pg_catalog.pg_index AS i
        WHERE
            i.indexrelid
            = pg_catalog.to_regclass(
                'public.idx_app_versions_unfinished_upload'
            )
            AND i.indisvalid
    ),
    $$((storage_provider = 'r2-direct'::text) AND (deleted = false))$$,
    'Only non-deleted direct uploads are indexed, regardless of age'
);

SELECT finish();

ROLLBACK;
