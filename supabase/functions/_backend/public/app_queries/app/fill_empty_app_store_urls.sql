WITH input AS (
  SELECT
    :iosUrl::nullable(text) AS ios_url,
    :androidUrl::nullable(text) AS android_url
)
UPDATE public.apps
SET ios_store_url = COALESCE(NULLIF(public.apps.ios_store_url, ''), input.ios_url),
    android_store_url = COALESCE(NULLIF(public.apps.android_store_url, ''), input.android_url)
FROM input
WHERE public.apps.app_id = :appId
  AND (
    (input.ios_url IS NOT NULL AND NULLIF(public.apps.ios_store_url, '') IS NULL)
    OR (input.android_url IS NOT NULL AND NULLIF(public.apps.android_store_url, '') IS NULL)
  )
RETURNING public.apps.ios_store_url, public.apps.android_store_url
