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
  own_expired_leases AS (
    SELECT l.lease_key, l.revision
    FROM public.user_aha_email_sync_leases AS l
    WHERE l.user_id = :userId::uuid
      AND l.expires_at <= :nowIso::timestamptz
      AND l.lease_key <> :leaseKey::text
    ORDER BY l.expires_at ASC, l.lease_key ASC
    LIMIT 20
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
        l.user_id = :userId::uuid
        OR l.lease_key = :leaseKey::text
      )
        AND lease_alias IS NOT NULL
        AND btrim(lease_alias) <> ''
    ) AS raw_aliases
    WHERE alias IS NOT NULL AND alias <> ''
  ),
  existing_fallback AS (
    SELECT l.lease_key
    FROM public.user_aha_email_sync_leases AS l
    WHERE l.lease_key = :fallbackLeaseKey::text
      AND l.sweep_token IS NULL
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
    WHERE NOT EXISTS (SELECT 1 FROM existing_fallback)
    ON CONFLICT (lease_key) DO UPDATE
      SET
        aliases = (
          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])
          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias
          WHERE alias IS NOT NULL AND btrim(alias) <> ''
        ),
        expires_at = EXCLUDED.expires_at,
        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
        updated_at = now()
      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL
    RETURNING lease_key, aliases, revision
  ),
  fallback_lease AS (
    INSERT INTO public.user_aha_email_sync_leases (
      lease_key,
      user_id,
      aliases,
      expires_at,
      updated_at
    )
    SELECT
      :fallbackLeaseKey::text,
      :userId::uuid,
      ma.aliases,
      :leaseExpiresAt::timestamptz,
      now()
    FROM merged_aliases AS ma
    WHERE NOT EXISTS (SELECT 1 FROM upserted_lease)
    ON CONFLICT (lease_key) DO UPDATE
      SET
        aliases = (
          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])
          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias
          WHERE alias IS NOT NULL AND btrim(alias) <> ''
        ),
        expires_at = EXCLUDED.expires_at,
        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
        updated_at = now()
      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL
    RETURNING lease_key, aliases, revision
  ),
  active_lease AS (
    SELECT lease_key, aliases, revision FROM upserted_lease
    UNION ALL
    SELECT lease_key, aliases, revision FROM fallback_lease
  ),
  all_aliases AS (
    SELECT DISTINCT alias
    FROM active_lease,
    LATERAL unnest(active_lease.aliases) AS alias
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
  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,
  (SELECT COALESCE(jsonb_agg(lease_key ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_keys,
  (SELECT COALESCE(jsonb_agg(revision::text ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_revisions,
  COALESCE((SELECT lease_key FROM active_lease LIMIT 1), :leaseKey::text) AS active_lease_key,
  COALESCE((SELECT revision::text FROM active_lease LIMIT 1), '0') AS active_lease_revision
