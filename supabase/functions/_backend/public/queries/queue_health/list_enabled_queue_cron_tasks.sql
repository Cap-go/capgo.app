SELECT task_type::text AS task_type,
       target,
       second_interval,
       minute_interval,
       hour_interval,
       run_at_hour,
       run_on_dow,
       run_on_day
FROM public.cron_tasks
WHERE enabled = true
  AND task_type IN ('function_queue', 'queue')
