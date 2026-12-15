SELECT
  pg_catalog.set_config('statement_timeout', '35s', true) AS statement_timeout,
  pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout,
  pg_catalog.set_config('TimeZone', 'UTC', true) AS timezone
