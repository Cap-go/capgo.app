SELECT
    queue_name,
    CASE
        WHEN queue_name ~ '^[A-Za-z_][A-Za-z0-9_]*$'
            THEN
                pg_catalog.to_regclass(
                    'pgmq.' || pg_catalog.quote_ident(lower('q_' || queue_name))
                ) IS NOT NULL
        ELSE FALSE
    END AS queue_table_exists,
    CASE
        WHEN queue_name ~ '^[A-Za-z_][A-Za-z0-9_]*$'
            THEN
                pg_catalog.to_regclass(
                    'pgmq.' || pg_catalog.quote_ident(lower('a_' || queue_name))
                ) IS NOT NULL
        ELSE FALSE
    END AS archive_table_exists
FROM pgmq.list_queues()
ORDER BY queue_name
