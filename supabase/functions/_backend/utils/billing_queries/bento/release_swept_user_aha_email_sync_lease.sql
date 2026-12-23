WITH
  all_aliases AS (
    SELECT DISTINCT lower(btrim(alias)) AS alias
    FROM (
      SELECT unnest(:aliases::text[]) AS alias
      UNION ALL
      SELECT lease_alias AS alias
      FROM public.user_aha_email_sync_leases AS l,
      LATERAL unnest(l.aliases) AS lease_alias
      WHERE l.lease_key = :leaseKey::text
    ) AS raw_aliases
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
  ),
  expected_check AS (
    SELECT
      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,
      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,
      (
        (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)
          = (
            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)
            FROM (
              SELECT DISTINCT lower(btrim(x)) AS alias
              FROM unnest(:expectedAliases::text[]) AS x
              WHERE btrim(x) <> ''
            ) AS norm_expected_aliases
          )
        AND (SELECT eligible_emails FROM eligible_owners)
          = (
            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)
            FROM (
              SELECT DISTINCT lower(btrim(x)) AS alias
              FROM unnest(:expectedEligibleEmails::text[]) AS x
              WHERE btrim(x) <> ''
            ) AS norm_expected_eligible
          )
      ) AS state_matches
  ),
  deleted_lease AS (
    DELETE FROM public.user_aha_email_sync_leases AS l
    WHERE (SELECT state_matches FROM expected_check) IS TRUE
      AND l.lease_key = :leaseKey::text
      AND l.sweep_token = :sweepToken::text
    RETURNING l.lease_key
  ),
  renewed_lease AS (
    UPDATE public.user_aha_email_sync_leases AS l
    SET
      aliases = (
        SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[])
        FROM all_aliases
      ),
      expires_at = :leaseExpiresAt::timestamptz,
      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
      updated_at = now()
    WHERE (SELECT state_matches FROM expected_check) IS FALSE
      AND l.lease_key = :leaseKey::text
      AND l.sweep_token = :sweepToken::text
    RETURNING l.lease_key
  ),
  recreated_repair_lease AS (
    INSERT INTO public.user_aha_email_sync_leases (
      lease_key,
      user_id,
      aliases,
      expires_at,
      sweep_token,
      sweep_attempts,
      updated_at
    )
    SELECT
      :repairLeaseKey::text,
      :userId::uuid,
      (SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[]) FROM all_aliases),
      :leaseExpiresAt::timestamptz,
      :sweepToken::text,
      LEAST(GREATEST(:sweepAttempts::integer, 0), 1000000),
      now()
    WHERE (SELECT state_matches FROM expected_check) IS FALSE
      AND NOT EXISTS (SELECT 1 FROM renewed_lease)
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
      WHERE public.user_aha_email_sync_leases.sweep_token = :sweepToken::text
    RETURNING lease_key
  )
SELECT
  ec.state_matches AS released,
  COALESCE(
    (SELECT lease_key FROM renewed_lease LIMIT 1),
    (SELECT lease_key FROM recreated_repair_lease LIMIT 1),
    :leaseKey::text
  ) AS active_lease_key,
  ec.all_aliases,
  ec.eligible_emails
FROM expected_check AS ec
