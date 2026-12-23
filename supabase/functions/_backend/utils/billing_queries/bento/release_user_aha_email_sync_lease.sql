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
  all_aliases AS (
    SELECT DISTINCT lower(btrim(alias)) AS alias
    FROM (
      SELECT unnest(:aliases::text[]) AS alias
      UNION ALL
      SELECT user_email AS alias FROM live_user WHERE user_email <> ''
      UNION ALL
      SELECT onboarding -> 'abtests_bento_sync' ->> 'email' AS alias
      FROM live_user
      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'
        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL
      UNION ALL
      SELECT elem AS alias
      FROM live_user,
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'
          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'
          ELSE '[]'::jsonb
        END
      ) AS elem
      UNION ALL
      SELECT lease_alias AS alias
      FROM public.user_aha_email_sync_leases AS l,
      LATERAL unnest(l.aliases) AS lease_alias
      WHERE (
        l.user_id = :userId::uuid
        OR l.lease_key = :leaseKey::text
      )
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
      EXISTS (SELECT 1 FROM live_user) AS user_exists,
      COALESCE((SELECT user_email FROM live_user), '') AS user_email,
      COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,
      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,
      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,
      (
        EXISTS (SELECT 1 FROM live_user) = :expectedUserExists::boolean
        AND COALESCE((SELECT user_email FROM live_user), '') = :expectedEmail::text
        AND COALESCE((SELECT user_eligible FROM live_user), false) = :expectedEligible::boolean
        AND (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)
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
      ) AS state_matches,
      (
        EXISTS (SELECT 1 FROM live_user)
        AND EXISTS (
          SELECT 1 FROM live_user AS lu
          WHERE (
            jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'
            AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
            AND (lu.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{"retired":true}'::jsonb
          ) OR (
            NOT (
              jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'
              AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
            )
            AND COALESCE(lu.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'
          )
        )
      ) AS needs_legacy_user_update
  ),
  updated_legacy_user AS (
    UPDATE public.users AS u
    SET onboarding = CASE
      WHEN jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'
        AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
      THEN COALESCE(u.onboarding, '{}'::jsonb) || '{"abtests_bento_sync":{"retired":true}}'::jsonb
      ELSE COALESCE(u.onboarding, '{}'::jsonb) - 'abtests_bento_sync'
    END
    FROM expected_check AS ec
    WHERE u.id = :userId::uuid
      AND ec.state_matches IS TRUE
      AND ec.needs_legacy_user_update IS TRUE
      AND lower(btrim(COALESCE(u.email, ''))) = :expectedEmail::text
      AND COALESCE(
        jsonb_typeof(u.onboarding -> 'intent') = 'string'
        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),
        false
      ) = :expectedEligible::boolean
      AND (
        (
          jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'
          AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
          AND (u.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{"retired":true}'::jsonb
        ) OR (
          NOT (
            jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'
            AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
          )
          AND COALESCE(u.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'
        )
      )
    RETURNING u.id
  ),
  deleted_leases AS (
    DELETE FROM public.user_aha_email_sync_leases AS l
    WHERE (SELECT state_matches FROM expected_check) IS TRUE
      AND (
        NOT (SELECT needs_legacy_user_update FROM expected_check)
        OR EXISTS (SELECT 1 FROM updated_legacy_user)
      )
      AND (
        l.lease_key = :leaseKey::text
        OR (l.user_id = :userId::uuid AND l.expires_at <= :nowIso::timestamptz)
      )
    RETURNING l.lease_key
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
  )
SELECT
  (
    ec.state_matches
    AND (NOT ec.needs_legacy_user_update OR EXISTS (SELECT 1 FROM updated_legacy_user))
  ) AS released,
  ec.user_exists,
  ec.user_email,
  ec.user_eligible,
  ec.all_aliases,
  ec.eligible_emails
FROM expected_check AS ec
