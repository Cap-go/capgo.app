UPDATE public.deploy_history
SET install_stats_email_sent_at = NULL
WHERE id = :deployId AND app_id = :appId AND install_stats_email_sent_at = :reportClaimedAt::timestamptz
