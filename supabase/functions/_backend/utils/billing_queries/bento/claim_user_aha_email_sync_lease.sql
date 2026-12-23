WITH
  updated_user AS (
    UPDATE public.users
    SET onboarding = COALESCE(onboarding, '{}'::jsonb)
      || jsonb_build_object(
        'abtests_bento_sync',
        (
          CASE
            WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'
            THEN onboarding -> 'abtests_bento_sync'
            ELSE '{}'::jsonb
          END
        )
        || jsonb_build_object(
          'leases',
          (
            CASE
              WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'leases') = 'object'
              THEN onboarding -> 'abtests_bento_sync' -> 'leases'
              ELSE '{}'::jsonb
            END
          )
          || jsonb_build_object(
            :leaseKey::text,
            jsonb_build_object(
              'emails',
              (
                SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)
                FROM (
                  SELECT lower(btrim(alias)) AS alias
                  FROM unnest(:aliases::text[]) AS alias
                  WHERE btrim(alias) <> ''
                  UNION
                  SELECT lower(btrim(email)) AS alias
                  WHERE email IS NOT NULL AND btrim(email) <> ''
                  UNION
                  SELECT lower(btrim(onboarding -> 'abtests_bento_sync' ->> 'email')) AS alias
                  WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'
                    AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL
                    AND btrim(onboarding -> 'abtests_bento_sync' ->> 'email') <> ''
                  UNION
                  SELECT lower(btrim(elem)) AS alias
                  FROM jsonb_array_elements_text(
                    CASE
                      WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'
                      THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'
                      ELSE '[]'::jsonb
                    END
                  ) AS elem
                  WHERE btrim(elem) <> ''
                  UNION
                  SELECT lower(btrim(lease_elem)) AS alias
                  FROM jsonb_each(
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
                  WHERE btrim(lease_elem) <> ''
                ) AS merged
              ),
              'expires_at',
              :leaseExpiresAt::text
            )
          )
        )
      )
    WHERE id = :userId::uuid
    RETURNING id, email, onboarding
  ),
  all_aliases AS (
    SELECT DISTINCT lower(btrim(alias)) AS alias
    FROM (
      SELECT unnest(:aliases::text[]) AS alias
      UNION ALL
      SELECT elem AS alias
      FROM updated_user,
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'leases' -> :leaseKey::text -> 'emails') = 'array'
          THEN onboarding -> 'abtests_bento_sync' -> 'leases' -> :leaseKey::text -> 'emails'
          ELSE '[]'::jsonb
        END
      ) AS elem
    ) AS raw_aliases
    WHERE alias IS NOT NULL AND btrim(alias) <> ''
  ),
  eligible_owners AS (
    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails
    FROM (
      SELECT lower(btrim(email)) AS alias
      FROM updated_user
      WHERE email IS NOT NULL
        AND btrim(email) <> ''
        AND jsonb_typeof(onboarding -> 'intent') = 'string'
        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')
      UNION
      SELECT lower(btrim(u.email)) AS alias
      FROM public.users AS u
      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias
      WHERE u.id <> :userId::uuid
        AND u.email IS NOT NULL
        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'
        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')
    ) AS eligible
  )
SELECT
  EXISTS (SELECT 1 FROM updated_user) AS user_exists,
  COALESCE((SELECT lower(btrim(COALESCE(email, ''))) FROM updated_user), '') AS user_email,
  COALESCE((
    SELECT
      jsonb_typeof(onboarding -> 'intent') = 'string'
      AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')
    FROM updated_user
  ), false) AS user_eligible,
  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,
  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails
