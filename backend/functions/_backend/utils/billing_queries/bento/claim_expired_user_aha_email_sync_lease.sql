WITH
  candidate AS (
    SELECT l.lease_key
    FROM public.user_aha_email_sync_leases AS l
    WHERE l.expires_at <= :nowIso::timestamptz
    ORDER BY l.expires_at ASC, l.lease_key ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.user_aha_email_sync_leases AS l
    SET
      sweep_token = :sweepToken::text,
      last_backoff_token = NULL,
      expires_at = :leaseExpiresAt::timestamptz,
      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
      updated_at = now()
    FROM candidate
    WHERE l.lease_key = candidate.lease_key
    RETURNING l.lease_key, l.user_id, l.aliases, l.sweep_attempts
  ),
  all_aliases AS (
    SELECT DISTINCT lower(btrim(alias)) AS alias
    FROM claimed,
    LATERAL unnest(claimed.aliases) AS alias
    WHERE alias IS NOT NULL AND btrim(alias) <> ''
  ),
  eligible_owners AS (
    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails
    FROM (
      SELECT DISTINCT lower(btrim(u.email)) AS alias
      FROM public.users AS u
      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias
      WHERE u.email IS NOT NULL
        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'
        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')
    ) AS eligible
  )
SELECT
  c.lease_key,
  c.user_id::text AS user_id,
  c.sweep_attempts,
  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,
  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails
FROM claimed AS c
LIMIT 1
