WITH
  live_user AS (
    SELECT
      id,
      lower(btrim(COALESCE(email, ''))) AS user_email,
      COALESCE(
        jsonb_typeof(onboarding -> 'intent') = 'string'
        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),
        false
      ) AS user_eligible,
      onboarding
    FROM public.users
    WHERE id = :userId::uuid
  ),
  merged_aliases AS (
    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases
    FROM (
      SELECT lower(btrim(alias)) AS alias
      FROM unnest(:aliases::text[]) AS alias
      WHERE alias IS NOT NULL AND btrim(alias) <> ''
      UNION
      SELECT user_email AS alias
      FROM live_user
      WHERE user_email <> ''
      UNION
      SELECT lower(btrim(onboarding -> 'abtests_bento_sync' ->> 'email')) AS alias
      FROM live_user
      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'
        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL
        AND btrim(onboarding -> 'abtests_bento_sync' ->> 'email') <> ''
      UNION
      SELECT lower(btrim(elem)) AS alias
      FROM live_user,
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'
          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'
          ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE elem IS NOT NULL AND btrim(elem) <> ''
      UNION
      SELECT lower(btrim(lease_alias)) AS alias
      FROM public.user_aha_email_sync_leases AS l,
      LATERAL unnest(l.aliases) AS lease_alias
      WHERE (
        (l.user_id = :userId::uuid AND l.expires_at > :nowIso::timestamptz)
        OR l.lease_key = :leaseKey::text
      )
        AND lease_alias IS NOT NULL
        AND btrim(lease_alias) <> ''
    ) AS raw_aliases
    WHERE alias IS NOT NULL AND alias <> ''
  ),
  pruned_expired_leases AS (
    DELETE FROM public.user_aha_email_sync_leases AS target
    WHERE target.user_id <> :userId::uuid
      AND target.expires_at <= :nowIso::timestamptz - interval '7 days'
      AND target.lease_key <> :leaseKey::text
      AND target.lease_key IN (
        SELECT l.lease_key
        FROM public.user_aha_email_sync_leases AS l
        WHERE l.user_id <> :userId::uuid
          AND l.expires_at <= :nowIso::timestamptz - interval '7 days'
          AND l.lease_key <> :leaseKey::text
        ORDER BY l.expires_at ASC
        LIMIT 50
        FOR UPDATE SKIP LOCKED
      )
  ),
  upserted_lease AS (
    INSERT INTO public.user_aha_email_sync_leases (
      lease_key,
      user_id,
      aliases,
      expires_at,
      updated_at
    )
    SELECT
      :leaseKey::text,
      :userId::uuid,
      ma.aliases,
      :leaseExpiresAt::timestamptz,
      now()
    FROM merged_aliases AS ma
    ON CONFLICT (lease_key) DO UPDATE
      SET
        aliases = (
          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])
          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias
          WHERE alias IS NOT NULL AND btrim(alias) <> ''
        ),
        expires_at = EXCLUDED.expires_at,
        updated_at = now()
    RETURNING aliases
  ),
  all_aliases AS (
    SELECT DISTINCT alias
    FROM (
      SELECT alias
      FROM upserted_lease,
      LATERAL unnest(upserted_lease.aliases) AS alias
      UNION ALL
      SELECT lower(btrim(lease_alias)) AS alias
      FROM public.user_aha_email_sync_leases AS l,
      LATERAL unnest(l.aliases) AS lease_alias
      WHERE l.user_id = :userId::uuid
        AND l.expires_at <= :nowIso::timestamptz
        AND l.lease_key <> :leaseKey::text
        AND lease_alias IS NOT NULL
        AND btrim(lease_alias) <> ''
    ) AS raw_all_aliases
    WHERE alias IS NOT NULL AND alias <> ''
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
  EXISTS (SELECT 1 FROM live_user) AS user_exists,
  COALESCE((SELECT user_email FROM live_user), '') AS user_email,
  COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,
  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,
  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails
