SELECT
  s.subname,
  s.subenabled,
  COALESCE(bool_or(ss.pid IS NOT NULL), false) AS has_apply_worker,
  COALESCE(bool_or(ss.last_msg_receipt_time IS NOT NULL), false) AS has_recent_receipt,
  MAX(EXTRACT(EPOCH FROM (now() - ss.last_msg_receipt_time)))
    FILTER (WHERE ss.last_msg_receipt_time IS NOT NULL) AS apply_lag_seconds,
  MAX(ss.last_msg_receipt_time) AS last_msg_receipt_time
FROM pg_subscription s
LEFT JOIN pg_stat_subscription ss ON ss.subname = s.subname
GROUP BY s.subname, s.subenabled
ORDER BY s.subname
