SELECT DISTINCT ch.app_id
FROM public.channels ch
LEFT JOIN public.orgs o ON o.id = ch.owner_org
WHERE ch.app_id = ANY(:appIds::varchar[])
  AND (o.default_channels_enabled IS NOT TRUE OR ch.version IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM public.channels d WHERE d.app_id = ch.app_id AND d.name = 'production'))
