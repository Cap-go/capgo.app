SELECT
  queue_name,
  pg_catalog.to_regclass('pgmq.q_' || queue_name) IS NOT NULL AS queue_table_exists,
  pg_catalog.to_regclass('pgmq.a_' || queue_name) IS NOT NULL AS archive_table_exists
FROM pgmq.list_queues()
ORDER BY queue_name
