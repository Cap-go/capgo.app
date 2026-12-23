UPDATE public.users
SET onboarding = COALESCE(onboarding, '{}'::jsonb)
  || jsonb_build_object(
    'abtests_bento_sync',
    (
      CASE
        WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'
        THEN (onboarding -> 'abtests_bento_sync') - 'retired'
        ELSE '{}'::jsonb
      END
    )
    || jsonb_build_object(
      'pending', true,
      'cleanup_emails', (
        SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)
        FROM (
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
          SELECT lower(btrim(alias)) AS alias
          FROM unnest(:aliases::text[]) AS alias
          WHERE btrim(alias) <> ''
        ) AS merged
      )
    )
  )
WHERE id = :userId::uuid
  AND lower(btrim(COALESCE(email, ''))) = :expectedEmail::text
  AND COALESCE(
    jsonb_typeof(onboarding -> 'intent') = 'string'
    AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),
    false
  ) = :expectedEligible::boolean
RETURNING onboarding -> 'abtests_bento_sync' AS bento_sync
