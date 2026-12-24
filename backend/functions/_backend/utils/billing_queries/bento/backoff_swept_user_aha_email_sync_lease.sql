WITH
  normalized_aliases AS (
    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases
    FROM (
      SELECT lower(btrim(alias)) AS alias
      FROM unnest(:aliases::text[]) AS alias
      WHERE alias IS NOT NULL AND btrim(alias) <> ''
    ) AS raw_aliases
  ),
  backed_off AS (
    UPDATE public.user_aha_email_sync_leases AS l
    SET
      sweep_token = NULL,
      last_backoff_token = :repairLeaseKey::text,
      sweep_attempts = LEAST(l.sweep_attempts + 1, 1000000),
      expires_at = :backoffUntil::timestamptz,
      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
      updated_at = now()
    WHERE (
      l.lease_key = :leaseKey::text
      OR l.lease_key = :repairLeaseKey::text
    )
      AND l.sweep_token = :sweepToken::text
    RETURNING l.lease_key, l.sweep_attempts, l.expires_at
  ),
  already_backed_off AS (
    SELECT l.lease_key, l.sweep_attempts, l.expires_at
    FROM public.user_aha_email_sync_leases AS l
    WHERE NOT EXISTS (SELECT 1 FROM backed_off)
      AND l.last_backoff_token = :repairLeaseKey::text
  ),
  recreated_repair_lease AS (
    INSERT INTO public.user_aha_email_sync_leases (
      lease_key,
      user_id,
      aliases,
      expires_at,
      sweep_token,
      last_backoff_token,
      sweep_attempts,
      updated_at
    )
    SELECT
      :repairLeaseKey::text,
      :userId::uuid,
      na.aliases,
      :backoffUntil::timestamptz,
      NULL,
      :repairLeaseKey::text,
      LEAST(GREATEST(:sweepAttempts::integer, 0) + 1, 1000000),
      now()
    FROM normalized_aliases AS na
    WHERE NOT EXISTS (SELECT 1 FROM backed_off)
      AND NOT EXISTS (SELECT 1 FROM already_backed_off)
      AND :preserveOnMissing::boolean IS TRUE
      AND cardinality(na.aliases) > 0
    ON CONFLICT DO NOTHING
    RETURNING lease_key, sweep_attempts, expires_at
  )
SELECT lease_key, sweep_attempts, expires_at
FROM backed_off
UNION ALL
SELECT lease_key, sweep_attempts, expires_at
FROM already_backed_off
UNION ALL
SELECT lease_key, sweep_attempts, expires_at
FROM recreated_repair_lease
LIMIT 1
