SELECT s.action::text AS action, count(*) AS count
FROM public.stats s
WHERE s.app_id = :appId
  AND s.version_name = :versionName
  AND s.created_at >= :startAt::timestamptz
  AND s.created_at < :endAt::timestamptz
  AND s.action = ANY(ARRAY[
    'app_initialization_failure',
    'canonical_path_fail',
    'checksum_fail',
    'decrypt_fail',
    'directory_path_fail',
    'download_fail',
    'download_manifest_brotli_fail',
    'download_manifest_checksum_fail',
    'download_manifest_file_fail',
    'finish_download_fail',
    'low_mem_fail',
    'manifest_path_fail',
    'set_fail',
    'unzip_fail',
    'update_fail',
    'windows_path_fail'
  ]::public.stats_action[])
  AND EXISTS (
    SELECT 1 FROM public.devices d
    WHERE d.app_id = s.app_id
      AND d.device_id = s.device_id
      AND d.default_channel = :channelName::text
  )
GROUP BY s.action
ORDER BY count DESC
LIMIT :limit::int
