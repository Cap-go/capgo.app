UPDATE public.apps
SET manifest_bundle_count = manifest_bundle_count + 1, updated_at = now()
WHERE app_id = :appId
