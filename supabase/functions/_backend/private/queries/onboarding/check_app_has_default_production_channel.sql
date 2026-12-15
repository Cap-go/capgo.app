SELECT EXISTS (
  SELECT 1
  FROM public.channels d
  JOIN public.orgs o ON o.id = d.owner_org
  WHERE d.app_id = :appId
    AND d.name = 'production'
    AND o.default_channels_enabled
) AS preset
