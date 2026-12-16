SELECT
  to_regclass(:queueTable) IS NOT NULL AS queue_table_exists,
  to_regclass(:archiveTable) IS NOT NULL AS archive_table_exists
