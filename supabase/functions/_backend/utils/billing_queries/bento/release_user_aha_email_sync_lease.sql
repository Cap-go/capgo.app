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
      SELECT lease_elem AS alias
      FROM live_user,
      LATERAL jsonb_each(
        CASE
          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'leases') = 'object'
          THEN onboarding -> 'abtests_bento_sync' -> 'leases'
          ELSE '{}'::jsonb
        END
      ) AS lease_entry(k, v),
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(lease_entry.v) = 'object'
            AND jsonb_typeof(lease_entry.v -> 'emails') = 'array'
          THEN lease_entry.v -> 'emails'
          ELSE '[]'::jsonb
        END
      ) AS lease_elem
    ) AS raw_aliases
    WHERE alias IS NOT NULL AND btrim(alias) <> ''
  ),
  eligible_owners AS (
    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails
    FROM (
      SELECT lower(btrim(u.email)) AS alias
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
      ) AS state_matches
  ),
  updated_user AS (
    UPDATE public.users AS u
    SET onboarding = CASE
      WHEN (
        SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
        FROM jsonb_each(
          CASE
            WHEN jsonb_typeof(u.onboarding -> 'abtests_bento_sync' -> 'leases') = 'object'
            THEN (u.onboarding -> 'abtests_bento_sync' -> 'leases') - :leaseKey::text
            ELSE '{}'::jsonb
          END
        ) AS remaining(k, v)
        WHERE jsonb_typeof(v) = 'object'
          AND (v ->> 'expires_at') IS NOT NULL
          AND jsonb_typeof(v -> 'expires_at') = 'string'
          AND (v ->> 'expires_at')::timestamptz > :nowIso::timestamptz
      ) <> '{}'::jsonb
      THEN COALESCE(u.onboarding, '{}'::jsonb)
        || jsonb_build_object(
          'abtests_bento_sync',
          (
            CASE
              WHEN jsonb_typeof(u.onboarding -> 'abtests_bento_sync') = 'object'
              THEN (u.onboarding -> 'abtests_bento_sync') - 'pending' - 'cleanup_emails' - 'email'
              ELSE '{}'::jsonb
            END
          )
          || jsonb_build_object(
            'leases',
            (
              SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
              FROM jsonb_each(
                CASE
                  WHEN jsonb_typeof(u.onboarding -> 'abtests_bento_sync' -> 'leases') = 'object'
                  THEN (u.onboarding -> 'abtests_bento_sync' -> 'leases') - :leaseKey::text
                  ELSE '{}'::jsonb
                END
              ) AS remaining(k, v)
              WHERE jsonb_typeof(v) = 'object'
                AND (v ->> 'expires_at') IS NOT NULL
                AND jsonb_typeof(v -> 'expires_at') = 'string'
                AND (v ->> 'expires_at')::timestamptz > :nowIso::timestamptz
            )
          )
        )
      WHEN jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'
        AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
      THEN COALESCE(u.onboarding, '{}'::jsonb) || '{"abtests_bento_sync":{"retired":true}}'::jsonb
      ELSE COALESCE(u.onboarding, '{}'::jsonb) - 'abtests_bento_sync'
    END
    FROM expected_check AS ec
    WHERE u.id = :userId::uuid
      AND ec.state_matches IS TRUE
      AND lower(btrim(COALESCE(u.email, ''))) = :expectedEmail::text
      AND COALESCE(
        jsonb_typeof(u.onboarding -> 'intent') = 'string'
        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),
        false
      ) = :expectedEligible::boolean
    RETURNING u.id
  )
SELECT
  (
    ec.state_matches
    AND (NOT ec.user_exists OR EXISTS (SELECT 1 FROM updated_user))
  ) AS released,
  ec.user_exists,
  ec.user_email,
  ec.user_eligible,
  ec.all_aliases,
  ec.eligible_emails
FROM expected_check AS ec
